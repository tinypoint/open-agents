#!/usr/bin/env bash
set -Eeuo pipefail

ROOT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
NAMESPACE=${K8S_SMOKE_NAMESPACE:-open-agents-smoke}
RELEASE=${K8S_SMOKE_RELEASE:-smoke}
CLUSTER_NAME=${K8S_SMOKE_CLUSTER_NAME:-open-agents-smoke-${GITHUB_RUN_ID:-$$}}
RUNTIME_IMAGE=open-agents-smoke:test
MIGRATOR_IMAGE=open-agents-migrator-smoke:test
TEMP_DIR=$(mktemp -d)
PORT_FORWARD_PIDS=()

require_command() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "Required command is unavailable: $1" >&2
    exit 1
  fi
}

for command in docker kind kubectl helm curl node openssl timeout; do
  require_command "$command"
done

diagnostics() {
  echo "Kubernetes smoke failed; collecting non-secret diagnostics" >&2
  kubectl -n "$NAMESPACE" get pods,deployments,services,pdb,jobs -o wide >&2 || true
  kubectl -n "$NAMESPACE" get events --sort-by=.lastTimestamp >&2 || true
  kubectl -n "$NAMESPACE" logs -l "app.kubernetes.io/instance=$RELEASE" \
    --all-containers --prefix --tail=200 >&2 || true
  kubectl -n "$NAMESPACE" logs pod/k8s-chat-stream-cas-smoke \
    --tail=200 >&2 || true
}

cleanup() {
  local exit_code=$?
  trap - EXIT
  for pid in "${PORT_FORWARD_PIDS[@]:-}"; do
    kill "$pid" >/dev/null 2>&1 || true
    wait "$pid" >/dev/null 2>&1 || true
  done
  if ((exit_code != 0)); then
    diagnostics
  fi
  if [[ ${KEEP_KIND_CLUSTER:-0} != 1 ]]; then
    kind delete cluster --name "$CLUSTER_NAME" >/dev/null 2>&1 || true
  else
    echo "Keeping kind cluster: $CLUSTER_NAME"
  fi
  rm -rf "$TEMP_DIR"
  exit "$exit_code"
}
trap cleanup EXIT

wait_for_http() {
  local url=$1
  for _ in $(seq 1 60); do
    if curl --fail --silent --show-error --max-time 2 "$url" >/dev/null 2>&1; then
      return 0
    fi
    sleep 1
  done
  return 1
}

echo "Creating kind cluster $CLUSTER_NAME"
timeout 180 kind create cluster --name "$CLUSTER_NAME" --wait 120s

kubectl create namespace "$NAMESPACE"
kubectl -n "$NAMESPACE" apply -f "$ROOT_DIR/deploy/kind/dependencies.yaml"
timeout 180 kubectl -n "$NAMESPACE" rollout status deployment/postgres
timeout 180 kubectl -n "$NAMESPACE" rollout status deployment/redis

echo "Building and loading application images"
timeout 1200 docker build --target runtime -t "$RUNTIME_IMAGE" "$ROOT_DIR"
timeout 1200 docker build --target migrator -t "$MIGRATOR_IMAGE" "$ROOT_DIR"
timeout 180 kind load docker-image --name "$CLUSTER_NAME" \
  "$RUNTIME_IMAGE" "$MIGRATOR_IMAGE"

SMOKE_TOKEN=$(openssl rand -hex 32)
DATABASE_URL="postgresql://openagents:openagents-smoke-password@postgres.${NAMESPACE}.svc.cluster.local:5432/openagents"
kubectl -n "$NAMESPACE" create secret generic open-agents-smoke-secrets \
  --from-literal=POSTGRES_URL="$DATABASE_URL" \
  --from-literal=WORKFLOW_POSTGRES_URL="$DATABASE_URL" \
  --from-literal=REDIS_URL="redis://redis.${NAMESPACE}.svc.cluster.local:6379" \
  --from-literal=BETTER_AUTH_SECRET="kind-smoke-better-auth-secret-not-for-production" \
  --from-literal=AI_GATEWAY_API_KEY="kind-smoke-unused-ai-key" \
  --from-literal=VERCEL_OIDC_TOKEN="kind-smoke-unused-oidc-token" \
  --from-literal=K8S_SMOKE_TOKEN="$SMOKE_TOKEN" >/dev/null

echo "Installing three replicas with Helm migrations and PDB enabled"
timeout 1200 helm upgrade --install "$RELEASE" \
  "$ROOT_DIR/deploy/helm/open-agents" \
  --namespace "$NAMESPACE" \
  --values "$ROOT_DIR/deploy/kind/values.yaml" \
  --wait --wait-for-jobs --timeout 15m
timeout 300 kubectl -n "$NAMESPACE" rollout status \
  deployment/"${RELEASE}-open-agents"
kubectl -n "$NAMESPACE" wait --for=condition=Ready pod \
  -l "app.kubernetes.io/instance=$RELEASE" --timeout=300s

cat <<EOF | kubectl -n "$NAMESPACE" apply -f - >/dev/null
apiVersion: v1
kind: Pod
metadata:
  name: k8s-chat-stream-cas-smoke
spec:
  restartPolicy: Never
  automountServiceAccountToken: false
  containers:
    - name: cas-smoke
      image: $MIGRATOR_IMAGE
      imagePullPolicy: Never
      command: ["node", "scripts/k8s-chat-stream-cas-smoke.ts"]
      env:
        - name: POSTGRES_URL
          valueFrom:
            secretKeyRef:
              name: open-agents-smoke-secrets
              key: POSTGRES_URL
EOF

for _ in $(seq 1 90); do
  CAS_PHASE=$(kubectl -n "$NAMESPACE" get pod k8s-chat-stream-cas-smoke \
    -o jsonpath='{.status.phase}')
  if [[ $CAS_PHASE == Succeeded ]]; then
    break
  fi
  if [[ $CAS_PHASE == Failed ]]; then
    kubectl -n "$NAMESPACE" logs k8s-chat-stream-cas-smoke >&2 || true
    exit 1
  fi
  sleep 1
done
if [[ ${CAS_PHASE:-} != Succeeded ]]; then
  echo "PostgreSQL CAS smoke timed out" >&2
  exit 1
fi
kubectl -n "$NAMESPACE" logs k8s-chat-stream-cas-smoke

POD_A=$(kubectl -n "$NAMESPACE" get pod \
  -l "app.kubernetes.io/instance=$RELEASE" \
  -o jsonpath='{.items[0].metadata.name}')
kubectl -n "$NAMESPACE" port-forward pod/"$POD_A" 18080:3000 \
  >"$TEMP_DIR/pod-port-forward.log" 2>&1 &
PORT_FORWARD_PIDS+=("$!")
wait_for_http "http://127.0.0.1:18080/api/health/live"

START_RESPONSE=$(curl --fail --silent --show-error --max-time 10 \
  -X POST -H "Authorization: Bearer $SMOKE_TOKEN" \
  "http://127.0.0.1:18080/api/internal/k8s-smoke")
RUN_ID=$(START_RESPONSE="$START_RESPONSE" node --input-type=module -e \
  'const value=JSON.parse(process.env.START_RESPONSE); if (!value.runId) throw new Error("Missing runId"); process.stdout.write(value.runId)')

SMOKE_BASE_URL=http://127.0.0.1:18080 \
SMOKE_RUN_ID="$RUN_ID" \
SMOKE_TOKEN="$SMOKE_TOKEN" \
SMOKE_OUTPUT_FILE="$TEMP_DIR/first.ndjson" \
  timeout 30 node "$ROOT_DIR/deploy/kind/read-first-chunk.mjs"

echo "Deleting the Pod that started workflow $RUN_ID"
timeout 120 kubectl -n "$NAMESPACE" delete pod "$POD_A" --wait=true

kubectl -n "$NAMESPACE" port-forward service/"${RELEASE}-open-agents" \
  18081:80 >"$TEMP_DIR/service-port-forward.log" 2>&1 &
PORT_FORWARD_PIDS+=("$!")
wait_for_http "http://127.0.0.1:18081/api/health/live"

timeout 120 curl --fail --silent --show-error --no-buffer --max-time 110 \
  -H "Authorization: Bearer $SMOKE_TOKEN" \
  "http://127.0.0.1:18081/api/internal/k8s-smoke?runId=${RUN_ID}&startIndex=1" \
  >"$TEMP_DIR/resumed.ndjson"

STATUS_RESPONSE=$(curl --fail --silent --show-error --max-time 10 \
  -H "Authorization: Bearer $SMOKE_TOKEN" \
  "http://127.0.0.1:18081/api/internal/k8s-smoke?action=status&runId=${RUN_ID}")
STATUS_RESPONSE="$STATUS_RESPONSE" node --input-type=module -e \
  'const value=JSON.parse(process.env.STATUS_RESPONSE); if (value.status !== "completed" || value.result?.chunkCount !== 5) throw new Error("Unexpected workflow status: " + JSON.stringify(value))'
node "$ROOT_DIR/deploy/kind/assert-stream.mjs" \
  "$TEMP_DIR/first.ndjson" "$TEMP_DIR/resumed.ndjson"

timeout 300 kubectl -n "$NAMESPACE" rollout status \
  deployment/"${RELEASE}-open-agents"
READY_REPLICAS=$(kubectl -n "$NAMESPACE" get deployment \
  "${RELEASE}-open-agents" -o jsonpath='{.status.readyReplicas}')
if [[ $READY_REPLICAS != 3 ]]; then
  echo "Expected 3 ready replicas after failover, observed $READY_REPLICAS" >&2
  exit 1
fi

echo "kind multi-replica failover smoke passed"
