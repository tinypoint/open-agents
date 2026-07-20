# Open Agents Helm chart

For release, rollback, dependency incidents, SQL diagnostics, backups, and
alert starting points, use the repository's
[Kubernetes operations runbook](../../../docs/runbooks/kubernetes-operations.md).

This chart runs the stateless web tier across multiple Pods while PostgreSQL,
Workflow PostgreSQL, Redis, the AI gateway, and sandbox infrastructure remain
external shared services. Requests do not require sticky sessions.

## Prerequisites

- Kubernetes 1.27 or newer
- Helm 3
- Metrics Server (when the default HPA is enabled)
- A runtime image built from the Dockerfile's `runtime` target
- A migration image built from the Dockerfile's `migrator` target
- External PostgreSQL, Workflow PostgreSQL, and Redis services
- An existing Kubernetes Secret created outside this chart

Never commit credentials in a values file. The chart does not render a Secret;
`.Values.secret.existingSecret` only names one that already exists. Use an
external secret controller or your deployment system to populate the five
always-required keys:

| Secret key | Purpose |
| --- | --- |
| `POSTGRES_URL` | Application PostgreSQL connection |
| `WORKFLOW_POSTGRES_URL` | Durable Workflow PostgreSQL connection |
| `REDIS_URL` | Shared rate limiting and metadata cache |
| `BETTER_AUTH_SECRET` | Session signing |
| `AI_GATEWAY_API_KEY` | AI gateway authentication |

Sandbox authentication is selected independently with `sandbox.authMode`:

- `accessToken` (the Kubernetes default) requires
  `VERCEL_SANDBOX_ACCESS_TOKEN` in the existing Secret and non-secret
  `sandbox.teamId` / `sandbox.projectId` values.
- `oidc` requires `VERCEL_OIDC_TOKEN` in the existing Secret and does not inject
  access-token credentials.

The following integration keys are optional. Their `secretKeyRef` entries use
`optional: true`, so the core application can start without unused OAuth or
GitHub App configuration:

| Optional Secret key | Purpose |
| --- | --- |
| `VERCEL_APP_CLIENT_SECRET` | Vercel OAuth sign-in |
| `NEXT_PUBLIC_VERCEL_APP_CLIENT_ID` | Vercel OAuth client ID |
| `GITHUB_CLIENT_SECRET` | GitHub OAuth client secret |
| `NEXT_PUBLIC_GITHUB_CLIENT_ID` | GitHub OAuth client ID |
| `GITHUB_APP_ID` | GitHub App ID |
| `GITHUB_APP_PRIVATE_KEY` | GitHub App private key |
| `NEXT_PUBLIC_GITHUB_APP_SLUG` | GitHub App slug |
| `GITHUB_WEBHOOK_SECRET` | GitHub webhook verification |

Additional provider-specific credentials can be injected with `extraEnv` or
`extraEnvFrom` without changing the chart.

## Install

Publish both images with immutable version tags or digests, then install:

```bash
helm upgrade --install open-agents deploy/helm/open-agents \
  --namespace open-agents --create-namespace \
  --set image.repository=registry.example/open-agents \
  --set image.tag=1.0.0 \
  --set migratorImage.repository=registry.example/open-agents-migrator \
  --set migratorImage.tag=1.0.0 \
  --set secret.existingSecret=open-agents-secrets \
  --set sandbox.teamId=team_... \
  --set sandbox.projectId=prj_... \
  --set config.appUrl=https://agents.example.com \
  --set config.nextPublicAppUrl=https://agents.example.com
```

The tag is mandatory and `latest` is rejected by the values schema. Setting a
`sha256:...` digest makes the rendered image reference use the digest while the
explicit tag remains release metadata.

`NEXT_PUBLIC_*` values can be embedded into Next.js browser assets during image
build. Build the runtime image with the same public origin and OAuth client IDs
that the release will reference; the Pod environment cannot rewrite an already
compiled browser bundle.

For OIDC instead, set `sandbox.authMode=oidc`; team and project values are then
unused. The values schema intentionally rejects an `accessToken` release with
empty team or project IDs.

## Credential rotation

Environment variables sourced from Secrets do not update inside an existing
process. Because this chart does not own the external Secret, it cannot hash its
contents into the Pod template to trigger a rollout. After rotating either the
Sandbox access token or OIDC token:

```bash
kubectl rollout restart deployment/<release>-open-agents -n <namespace>
kubectl rollout status deployment/<release>-open-agents -n <namespace>
```

Verify `/api/health/ready` after the rollout. Automate the restart with your
external secret controller if it supports rollout annotations. Do not place the
token itself in an annotation or Helm value.

## Database release ordering

Two `pre-install,pre-upgrade` hook Jobs run the migration image. Weight `-20`
runs `args: ["app"]` first; after it succeeds, weight `-10` runs
`args: ["workflow"]`. Helm waits for each Job and blocks the release on failure.
Successful Jobs are removed; failed Jobs remain for inspection and are replaced
before the next hook attempt. Both migration commands are idempotent, but only
one Helm release operation should run at a time.

Migrations are never application init containers and never run during Pod
startup. This prevents every replica from racing to migrate the same database.

## Availability and scaling

Defaults keep at least three replicas through the HPA and permit only safe
rolling updates (`maxUnavailable: 0`). The PDB requires two available Pods.
Preferred hostname anti-affinity and zone topology spreading reduce correlated
failure without making a small cluster unschedulable. Health endpoints drive
startup, readiness, and liveness probes; termination includes a pre-stop drain
delay and a 60-second grace period.

The HPA initially scales on CPU and memory. For production agent workloads,
add an external/custom metric for Workflow queue lag or oldest-job age after a
metrics adapter is available; resource utilization alone cannot observe queue
pressure. Keep `autoscaling.minReplicas >= 3` while PDB `minAvailable` is `2`.

## Structured logs and metrics boundary

The server writes one-line JSON records for Workflow World lifecycle, critical
chat Workflow transitions, Sandbox provider failures, and readiness state
changes. `observability.serviceName` and `observability.deploymentVersion`
label every record; Pod name, namespace, and UID come from the Downward API.
Unchanged readiness failures are limited by
`observability.readinessFailureLogThrottleSeconds` (60 seconds by default).

The chart does not install a log collector, metrics exporter, ServiceMonitor,
Prometheus, or alert rules. Ship stdout/stderr with the platform's collector
and use the linked operations runbook to create dependency and application
alerts. Do not interpret the `observability` values as an in-process metrics
implementation.

## Ingress and SSE

Ingress is controller-neutral and disabled by default. No sticky-session
annotation is required. For ingress-nginx, a typical SSE configuration is:

```yaml
ingress:
  enabled: true
  className: nginx
  annotations:
    nginx.ingress.kubernetes.io/proxy-buffering: "off"
    nginx.ingress.kubernetes.io/proxy-read-timeout: "3600"
    nginx.ingress.kubernetes.io/proxy-send-timeout: "3600"
```

Use the equivalent buffering and timeout settings for your controller or load
balancer. These annotations are examples, not chart defaults.

## NetworkPolicy

The default policy allows inbound port 3000, DNS over UDP, and all outbound TCP.
Broad TCP egress is intentional because PostgreSQL, Redis, AI APIs, GitHub,
Vercel, and sandbox endpoints can be external and dynamically addressed.
Kubernetes NetworkPolicy cannot restrict traffic by domain name and this chart
does not claim to provide an FQDN allowlist.

`networkPolicy.egressMode: append` retains the safe defaults and appends
`additionalEgress`. Set it to `replace` only when supplying a complete egress
list for DNS and every dependency, normally with a CNI that supports the policy
features you need.

## Validation

Run the repository check, plus Helm and kubeconform when installed:

```bash
pnpm helm:check
helm lint deploy/helm/open-agents \
  --set sandbox.teamId=team_test --set sandbox.projectId=project_test
helm template open-agents deploy/helm/open-agents \
  --set sandbox.teamId=team_test --set sandbox.projectId=project_test \
  | kubeconform -strict -summary
```

The repository checker always enforces security, migration ordering, Secret,
image-tag, and workload constraints. It also invokes Helm and kubeconform when
those binaries are available.

## Multi-replica failover smoke

The repository includes a destructive, disposable kind test that proves the
shared-state assumptions rather than only checking rendered YAML. It builds the
`runtime` and `migrator` image targets, starts PostgreSQL and Redis, installs
three web replicas with the PDB enabled, and runs two assertions:

- 20 processes concurrently claim one chat's active stream slot in real
  PostgreSQL; exactly one claimant must win and match the stored value.
- A deterministic Workflow is started by direct request to one Pod. After its
  first durable chunk that Pod is deleted, then the stream is resumed through
  the Service from the next index. All five chunks must be ordered and unique,
  the Workflow must complete, and the Deployment must recover three ready
  replicas without sticky sessions.

Run it only on a machine with Docker, kind, kubectl, Helm, curl, Node.js,
OpenSSL, and GNU `timeout`:

```bash
pnpm k8s:smoke
```

The script creates and removes a uniquely named kind cluster. Set
`KEEP_KIND_CLUSTER=1` to retain a failed cluster for manual inspection. It
prints bounded non-secret Kubernetes diagnostics on failure.

The smoke API is not enabled by normal chart values. The kind-only values file
injects `K8S_SMOKE_TOKEN` from its ephemeral existing Secret through
`extraEnv`; without that variable, or with a wrong bearer token, the internal
route responds as if it does not exist. Never enable this endpoint in a normal
production release.
