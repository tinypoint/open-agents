# Kubernetes migration acceptance

This record covers the six implementation batches for the horizontally
scalable Open Agents runtime. It is intentionally explicit about the boundary
between repository validation and a real cluster execution.

## Accepted capabilities

- Stateless multi-replica web/runtime image and separate release migrator.
- Shared business PostgreSQL, Workflow PostgreSQL World, and Redis; no sticky
  sessions or Pod-local durable chat state.
- Ordered application and Workflow migration hooks, security contexts,
  probes, PDB, HPA defaults, graceful termination, and NetworkPolicy baseline.
- Explicit Sandbox access-token/OIDC modes with external Secret ownership.
- Deterministic token-hidden Workflow failover API, real PostgreSQL chat CAS
  race, and three-replica kind Pod deletion/resume test in CI.
- Safe structured JSON lifecycle logs, Kubernetes Pod identity, readiness
  transition/throttle logs, and a production operations runbook.

## Repository verification

The final local verification must record results for formatting/lint,
TypeScript, all isolated tests, production build, migrator artifact check,
Helm lint/render in access-token and OIDC modes, kubeconform, ShellCheck, and
`git diff --check`. Known non-fatal build output is limited to the upstream
Workflow serde package's missing input source map and Better Auth warning when
the local build intentionally has no production secret.

Final local results on 2026-07-19:

- `pnpm check`: passed with zero warnings and zero errors.
- `pnpm typecheck`: all four TypeScript tasks passed.
- `pnpm test:isolated`: all 119 isolated test files passed.
- `pnpm build`: production build passed; Workflow produced a manifest with 42
  steps, four workflows, and one class. The two known non-fatal warnings above
  were observed.
- `pnpm --dir apps/web release:migrator:check`: passed, including the required
  PostgreSQL CAS smoke script.
- Helm 3.16.4 lint/template: access-token and OIDC modes both passed.
- kubeconform 0.6.7 strict validation: 18 resources valid, zero invalid,
  errors, or skipped resources across both auth-mode renders.
- ShellCheck 0.10.0 and `bash -n`: `deploy/kind/smoke.sh` passed.
- `git diff --check`: passed.

## External execution boundary

This workstation has no Docker daemon, kind, or kubectl. Therefore it did not
execute either Docker image build or the real kind failover test, and this
document does not claim that it did. `.github/workflows/kind-smoke.yml` installs
checksum-locked tools and executes the runtime/migrator builds, migrations,
three-replica rollout, 20-way CAS, Pod deletion, indexed stream resume, and
replica recovery. That CI result is the remaining real-environment acceptance
gate.
