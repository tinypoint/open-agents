# Kubernetes operations runbook

This runbook covers the self-hosted Helm deployment in
`deploy/helm/open-agents`. The application currently emits structured JSON
logs and exposes liveness/readiness HTTP endpoints. It does **not** expose a
Prometheus endpoint, install collectors, or create alerting rules; metrics and
log shipping must be supplied by the platform or a future exporter.

## Release and rollback

1. Build immutable `runtime` and `migrator` images from the same commit and
   publish both by digest or immutable tag.
2. Back up both the business and Workflow databases before any migration.
3. Run one `helm upgrade --install` at a time. The pre-upgrade hooks execute
   `<release>-open-agents-migrate-app` first (weight `-20`, `args: ["app"]`),
   then `<release>-open-agents-migrate-workflow` (weight `-10`,
   `args: ["workflow"]`). A failure blocks the rollout and retains the failed
   Job for inspection.
4. Verify the Deployment, readiness, structured startup logs, and a real chat
   start/reconnect/stop before declaring the release healthy.

```bash
helm upgrade --install open-agents deploy/helm/open-agents \
  --namespace open-agents --values values.production.yaml \
  --wait --wait-for-jobs --timeout 15m
kubectl rollout status deployment/open-agents-open-agents -n open-agents
kubectl get pods,jobs,pdb,hpa -n open-agents
```

An application rollback is `helm rollback <release> <revision> --wait`, but a
Helm rollback does not reverse PostgreSQL migrations. Confirm the old runtime
is forward-compatible with the migrated schemas. If it is not, stop the
rollout and restore both databases to the same pre-release recovery point
before restoring the old application. Never improvise a down migration in
production.

## Health and structured logs

- `/api/health/live` proves only that the process can answer HTTP.
- `/api/health/ready` validates configuration and probes business PostgreSQL,
  Workflow PostgreSQL, and Redis. A `503` removes the Pod from Service
  endpoints; it does not restart the Pod.
- Readiness failures are logged on state change, at most once per configured
  throttle interval while unchanged, and once on recovery. The default is 60
  seconds (`observability.readinessFailureLogThrottleSeconds`).
- JSON logs include `timestamp`, `level`, `event`, `service`, `podName`,
  `podNamespace`, `podUid`, and `deploymentVersion`. Sensitive keys, configured
  secrets, bearer values, and URL credentials are redacted. Do not put raw
  request bodies, provider headers, connection URLs, or tokens into new log
  fields.

```bash
kubectl port-forward service/open-agents-open-agents 3000:80 -n open-agents
curl --fail --silent http://127.0.0.1:3000/api/health/live
curl --fail --silent http://127.0.0.1:3000/api/health/ready | jq .
kubectl logs deployment/open-agents-open-agents -n open-agents \
  --all-containers --prefix --since=15m | jq -c 'select(.event != null)'
```

## Pod and Workflow recovery

Chat runs and stream chunks live in Workflow PostgreSQL, while
`chats.active_stream_id` lives in business PostgreSQL. Requests require no
sticky session. After a Pod disappears, another Pod's Workflow worker claims
queued work and the client resumes the stream using its stored run ID and
chunk index.

For one failed Pod, verify that the Deployment returns to its desired replicas,
the PDB still has two available Pods, and logs show `workflow.world.started` on
the replacement. Refresh the chat or reconnect its stream; do not clear
`active_stream_id` manually. A terminal or missing run is reconciled by the
application.

```bash
kubectl get pods,pdb -n open-agents -o wide
kubectl rollout status deployment/open-agents-open-agents -n open-agents
kubectl logs deployment/open-agents-open-agents -n open-agents \
  --since=15m --prefix | jq -c \
  'select(.event | startswith("workflow.") or startswith("chat.workflow."))'
```

If work remains pending, check ready Pods, Workflow World startup failures,
PostgreSQL connectivity, queue lag, and locks in that order. Do not edit
Graphile Worker or Workflow tables to force a retry; preserve evidence and
recover the dependency or roll forward.

## Dependency incidents

### Business or Workflow PostgreSQL

A business database outage fails readiness and session/chat writes. A Workflow
database outage also stops durable progress and stream recovery. Check provider
health, DNS/network policy, server connection limits, TLS settings, and the
correct Secret key. Keep Pods unready until the dependency is stable; avoid a
restart storm because restarts do not repair PostgreSQL.

### Redis

Redis is required for production readiness and cross-instance rate limiting
and metadata caching. Confirm DNS, authentication, TLS scheme, memory/eviction,
and latency. A Redis outage should not be "fixed" by silently switching each
Pod to local state because that breaks multi-instance consistency.

### Sandbox credentials or provider

Look for `sandbox.credentials.invalid`, `sandbox.provider.create_failed`, and
`sandbox.provider.connect_failed`. In access-token mode the token, team ID, and
project ID must be configured together. In OIDC mode verify token issuance and
audience/expiry. Test credentials with a new disposable sandbox after rotation;
existing sandboxes may still need provider access to reconnect.

### Secret rotation

Update the externally managed Secret, then explicitly restart the Deployment;
environment variables do not update in a running process and this chart cannot
hash a Secret it does not own.

```bash
kubectl rollout restart deployment/open-agents-open-agents -n open-agents
kubectl rollout status deployment/open-agents-open-agents -n open-agents
curl --fail --silent http://127.0.0.1:3000/api/health/ready | jq .
```

Never print or describe the Secret, pass credentials with `--set`, or place
them in annotations. Rotate one dependency at a time and retain the previous
credential until the new rollout is healthy when the provider supports overlap.

## PostgreSQL capacity and diagnostics

Budget connections before scaling. With defaults, each ready Pod can use up to
10 application-pool connections plus
`WORKFLOW_POSTGRES_MAX_POOL_SIZE` (12 by default), while readiness creates up
to two short-lived PostgreSQL connections. For `R` replicas reserve at least
`R * (10 + workflow_pool + 2)` plus migration, administration, backup, and
provider headroom. If business and Workflow URLs use different servers, budget
each separately. Keep Workflow pool size at least worker concurrency plus two.

The following read-only queries were checked against
`@workflow/world-postgres@5.0.0-beta.5` and its
`graphile-worker@0.16.6`. Graphile's default schema is `graphile_worker`; replace
it if `GRAPHILE_WORKER_SCHEMA` is customized.

Workflow run state and age:

```sql
SELECT status,
       count(*) AS runs,
       max(now() - updated_at) AS oldest_unchanged
FROM workflow.workflow_runs
GROUP BY status
ORDER BY status;

SELECT id, name, status, created_at, started_at, updated_at, completed_at,
       now() - updated_at AS unchanged_for, error_code
FROM workflow.workflow_runs
WHERE status IN ('pending', 'running', 'failed')
ORDER BY updated_at ASC
LIMIT 100;
```

Workflow waits and retrying/failed steps:

```sql
SELECT status, count(*) AS waits, min(resume_at) AS next_resume_at
FROM workflow.workflow_waits
GROUP BY status;

SELECT status, count(*) AS steps,
       max(attempt) AS highest_attempt,
       min(retry_after) FILTER (WHERE retry_after IS NOT NULL) AS next_retry
FROM workflow.workflow_steps
GROUP BY status;
```

Graphile queue lag, retries, exhausted jobs, and locks:

```sql
SELECT task_identifier,
       count(*) FILTER (WHERE attempts < max_attempts) AS unfinished,
       count(*) FILTER (WHERE locked_at IS NOT NULL) AS locked,
       count(*) FILTER (WHERE attempts > 0) AS retried,
       count(*) FILTER (WHERE attempts >= max_attempts) AS exhausted,
       min(run_at) FILTER (
         WHERE run_at <= now() AND attempts < max_attempts
       ) AS oldest_ready_at,
       extract(epoch FROM (
         now() - (min(run_at) FILTER (
           WHERE run_at <= now() AND attempts < max_attempts
         ))
       )) AS oldest_ready_seconds
FROM graphile_worker.jobs
GROUP BY task_identifier
ORDER BY task_identifier;

SELECT id, task_identifier, queue_name, run_at, attempts, max_attempts,
       locked_at, locked_by, (last_error IS NOT NULL) AS has_last_error
FROM graphile_worker.jobs
WHERE locked_at IS NOT NULL OR attempts > 0
ORDER BY COALESCE(locked_at, run_at) ASC
LIMIT 100;
```

Database sessions and lock waits without printing query text or credentials:

```sql
SELECT datname, usename, application_name, state, wait_event_type, wait_event,
       count(*) AS connections,
       max(now() - state_change) AS oldest_state
FROM pg_stat_activity
WHERE pid <> pg_backend_pid()
GROUP BY datname, usename, application_name, state, wait_event_type, wait_event
ORDER BY connections DESC;

SELECT blocked.pid AS blocked_pid,
       blocking.pid AS blocking_pid,
       now() - blocked.query_start AS blocked_for,
       blocked.wait_event_type,
       blocked.wait_event
FROM pg_stat_activity AS blocked
CROSS JOIN LATERAL unnest(pg_blocking_pids(blocked.pid)) AS blocker(blocking_pid)
JOIN pg_stat_activity AS blocking ON blocking.pid = blocker.blocking_pid
ORDER BY blocked_for DESC;
```

## Backup, restore, and Workflow upgrades

Backups must cover both `POSTGRES_URL` and `WORKFLOW_POSTGRES_URL`. If they are
the same database, the backup must include business tables plus the `workflow`
and `graphile_worker` schemas and migration metadata. If they are separate,
take coordinated backups or use a common point-in-time recovery timestamp.
Restoring only business data loses active agent execution; restoring only
Workflow data breaks its chat/session references.

Test restores regularly in an isolated environment. Restore both databases,
run readiness, compare run/queue counts, then execute the kind smoke or an
equivalent start/delete/resume test before accepting the recovery procedure.

Workflow is pinned to a beta release. Before upgrading it:

1. Read the package changelog and inspect both Workflow and Graphile migration
   diffs; never assume beta schemas or retry behavior are stable.
2. Restore production-like backups into staging and run both migration hooks.
3. Verify old active runs, waits, streams, cancellation, and Pod failover using
   the new runtime.
4. Back up production, prevent concurrent Helm releases, roll forward one
   version, and monitor queue lag/failures through the full rollback window.
5. Roll back application code only when schema compatibility is documented;
   otherwise restore both coordinated backups.

## Monitoring and alert starting points

These are initial thresholds to tune against real traffic, not built-in rules:

| Signal | Starting warning / critical threshold |
| --- | --- |
| HTTP 5xx | >1% / >5% for 5 minutes, excluding expected client cancellations |
| HTTP latency | p95 >2s / >5s for 10 minutes on non-stream start/status routes |
| SSE reconnects | >10% / >25% of active chats reconnecting within 10 minutes |
| SSE disconnects | abrupt disconnect rate doubles / triples baseline for 10 minutes |
| Queue lag | oldest ready job >30s / >120s for 5 minutes |
| Workflow failures | >2% / >5% of terminal runs over 15 minutes |
| Workflow retries | jobs with `attempts > 0` >5% / >15% of queue for 10 minutes |
| Exhausted jobs | any for 5 minutes / >5 immediately |
| DB connections | >70% / >85% of server limit for 10 minutes |
| DB lock waits | oldest wait >10s / >60s |
| Redis | command p95 >20ms / >100ms; any sustained connection failures are critical |
| Sandbox provider | create/connect failures >2% / >10% over 10 minutes |
| Model latency | time-to-first-token p95 >10s / >30s for 15 minutes |
| Model cost | daily spend >120% / >150% of forecast, plus per-user anomaly controls |

Use ingress/load-balancer telemetry for HTTP and SSE, PostgreSQL/Redis provider
metrics or exporters for dependencies, the SQL above for Workflow/queue state,
and aggregate the JSON event logs for application failures. Model latency and
cost require gateway/provider usage telemetry. The repository does not yet
expose these as Prometheus metrics.

## Kind acceptance smoke

`pnpm k8s:smoke` creates a disposable cluster, installs PostgreSQL/Redis and
three replicas, verifies the real chat CAS, deletes the Pod that started a
deterministic Workflow, resumes through the Service without sticky sessions,
and checks ordered duplicate-free completion plus replica recovery. CI runs the
same script with pinned kind, kubectl, Helm, and kubeconform binaries. Use
`KEEP_KIND_CLUSTER=1` only for temporary investigation; never point the script
at a shared production cluster.
