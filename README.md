# Open Agents

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?project-name=open-agents&repository-name=open-agents&repository-url=https%3A%2F%2Fgithub.com%2Fvercel-labs%2Fopen-agents&demo-title=Open+Agents&demo-description=Open-source+reference+app+for+building+and+running+background+coding+agents+on+Vercel.&demo-url=https%3A%2F%2Fopen-agents.dev%2F&env=POSTGRES_URL%2CBETTER_AUTH_SECRET%2CNEXT_PUBLIC_VERCEL_APP_CLIENT_ID%2CVERCEL_APP_CLIENT_SECRET%2CNEXT_PUBLIC_GITHUB_CLIENT_ID%2CGITHUB_CLIENT_SECRET%2CGITHUB_APP_ID%2CGITHUB_APP_PRIVATE_KEY%2CNEXT_PUBLIC_GITHUB_APP_SLUG%2CGITHUB_WEBHOOK_SECRET&envDescription=Neon+can+provide+POSTGRES_URL+automatically.+Generate+BETTER_AUTH_SECRET+yourself%2C+then+add+your+Vercel+OAuth+and+GitHub+App+credentials+for+a+full+deployment.&products=%255B%257B%2522type%2522%253A%2522integration%2522%252C%2522protocol%2522%253A%2522storage%2522%252C%2522productSlug%2522%253A%2522neon%2522%252C%2522integrationSlug%2522%253A%2522neon%2522%257D%252C%257B%2522type%2522%253A%2522integration%2522%252C%2522protocol%2522%253A%2522storage%2522%252C%2522productSlug%2522%253A%2522upstash-kv%2522%252C%2522integrationSlug%2522%253A%2522upstash%2522%257D%255D&skippable-integrations=1)

Open Agents is an open-source reference app for building and running background coding agents on Vercel. It includes the web UI, the agent runtime, sandbox orchestration, and the GitHub integration needed to go from prompt to code changes without keeping your laptop involved.

The repo is meant to be forked and adapted, not treated as a black box.

## What it is

Open Agents is a three-layer system:

```text
Web -> Agent workflow -> Sandbox VM
```

- The web app handles auth, sessions, chat, and streaming UI.
- The agent runs as a durable workflow on Vercel.
- The sandbox is the execution environment: filesystem, shell, git, dev servers, and preview ports.

### The key architectural decision: the agent is not the sandbox

The agent does not run inside the VM. It runs outside the sandbox and interacts with it through tools like file reads, edits, search, and shell commands.

That separation is the main point of the project:

- agent execution is not tied to a single request lifecycle
- sandbox lifecycle can hibernate and resume independently
- model/provider choices and sandbox implementation can evolve separately
- the VM stays a plain execution environment instead of becoming the control plane

## Current capabilities

- chat-driven coding agent with file, search, shell, task, skill, and web tools
- durable multi-step execution with Workflow SDK-backed runs, streaming, and cancellation
- isolated Vercel sandboxes with snapshot-based resume
- repo cloning and branch work inside the sandbox
- optional auto-commit, push, and PR creation after a successful run
- session sharing via read-only links
- optional voice input via ElevenLabs transcription

## Runtime notes

A few details that matter for understanding the current implementation:

- Chat requests start a workflow run instead of executing the agent inline.
- Each agent turn can continue across many persisted workflow steps.
- Active runs can be resumed by reconnecting to the stream for the existing workflow.
- Sandboxes expose ports `3000`, `5173`, `4321`, and `8000`, can optionally use a configured base snapshot, and hibernate after inactivity.
- Auto-commit and auto-PR are supported, but they are preference-driven features, not always-on behavior.

## Environment variables

See `apps/web/.env.example` for the full list. Summary:

### Minimum runtime

```env
POSTGRES_URL=
BETTER_AUTH_SECRET=
APP_URL=http://localhost:3000
NEXT_PUBLIC_APP_URL=http://localhost:3000
AI_GATEWAY_API_KEY=
WORKFLOW_TARGET_WORLD=@workflow/world-postgres
WORKFLOW_POSTGRES_URL=
# Choose one Vercel Sandbox authentication mode outside Vercel:
VERCEL_SANDBOX_ACCESS_TOKEN=
VERCEL_SANDBOX_TEAM_ID=
VERCEL_SANDBOX_PROJECT_ID=
# Or: VERCEL_OIDC_TOKEN=
```

- `APP_URL` / `NEXT_PUBLIC_APP_URL`: canonical public origin. Set both to the
  same value for non-Vercel deployments. `NEXT_PUBLIC_APP_URL` is embedded in
  browser assets at build time.
- `AI_GATEWAY_API_KEY`: required when the app is not using Vercel OIDC.
- `AI_GATEWAY_BASE_URL`: optional custom AI Gateway endpoint.
- `WORKFLOW_TARGET_WORLD`: use `@workflow/world-postgres` for long-running,
  self-hosted deployments. World selection happens at runtime; the production
  build does not need database credentials.
- `WORKFLOW_POSTGRES_URL`: durable Workflow event, stream, and queue database.
  It is checked independently from `POSTGRES_URL`, even when both values point
  to the same PostgreSQL instance.
- `WORKFLOW_POSTGRES_JOB_PREFIX`: Graphile Worker job-name namespace; use a
  stable, application-specific value such as `open-agents`.
- `WORKFLOW_POSTGRES_WORKER_CONCURRENCY`: jobs handled concurrently by each app
  process. Set it explicitly in Kubernetes; this repo recommends a conservative
  per-Pod value of `10`. The SDK itself defaults to `50` when it is omitted.
- `WORKFLOW_POSTGRES_MAX_POOL_SIZE`: per-process Workflow PostgreSQL pool size.
  It must be at least worker concurrency plus two; use `12` with the recommended
  per-Pod concurrency of `10`.
- For Vercel Sandbox outside Vercel, configure the complete
  `VERCEL_SANDBOX_ACCESS_TOKEN` / `VERCEL_SANDBOX_TEAM_ID` /
  `VERCEL_SANDBOX_PROJECT_ID` triple, or use `VERCEL_OIDC_TOKEN`. Partial access
  credentials are rejected and production readiness fails when neither mode is
  available.

### Required for sign-in (Vercel OAuth)

```env
NEXT_PUBLIC_VERCEL_APP_CLIENT_ID=
VERCEL_APP_CLIENT_SECRET=
```

### Required for GitHub repo access, pushes, and PRs

```env
NEXT_PUBLIC_GITHUB_CLIENT_ID=
GITHUB_CLIENT_SECRET=
GITHUB_APP_ID=
GITHUB_APP_PRIVATE_KEY=
NEXT_PUBLIC_GITHUB_APP_SLUG=
GITHUB_WEBHOOK_SECRET=
```

### Optional

```env
REDIS_URL=
KV_URL=
OPEN_AGENTS_RESOURCE_PROFILE=
VERCEL_PROJECT_PRODUCTION_URL=
NEXT_PUBLIC_VERCEL_PROJECT_PRODUCTION_URL=
VERCEL_SANDBOX_BASE_SNAPSHOT_ID=
ELEVENLABS_API_KEY=
```

- `REDIS_URL` / `KV_URL`: optional in development; required in production for cross-instance rate limiting and shared metadata caching.
- `OPEN_AGENTS_RESOURCE_PROFILE`: optional deployment resource profile. Set to `hobby` to use Hobby-compatible defaults for chat and sandbox resources; leave unset for standard behavior.
- `VERCEL_PROJECT_PRODUCTION_URL` / `NEXT_PUBLIC_VERCEL_PROJECT_PRODUCTION_URL`: canonical production URL for metadata and some callback behavior.
- `VERCEL_SANDBOX_BASE_SNAPSHOT_ID`: optional base snapshot for fresh sandboxes. If unset, sandboxes start from Vercel's standard Sandbox runtime. Use a snapshot created in/accessible to your own Vercel scope.
- `ELEVENLABS_API_KEY`: voice transcription.

## Build and run the production container

The production image uses the Next.js standalone output, runs as the non-root
`node` user, and never runs database migrations while building or starting.

```bash
docker build -t open-agents .
docker run --rm -p 3000:3000 --env-file apps/web/.env.local open-agents
```

Build the dedicated release image once and run its two explicit commands before
rolling out a new application version:

```bash
docker build --target migrator -t open-agents-migrator .
docker run --rm -e POSTGRES_URL open-agents-migrator app
docker run --rm -e WORKFLOW_POSTGRES_URL open-agents-migrator workflow
```

The `migrator` target uses Node 24 and the frozen lockfile dependency graph. It
runs as the non-root `node` user and contains both the application's TypeScript
and SQL migrations and the Workflow bootstrap package, including its published
`src/drizzle/migrations` payload. This content stays out of the final standalone
runtime image. Its entrypoint only accepts `app` or `workflow`, so Kubernetes
Jobs can set `args: ["app"]` or `args: ["workflow"]` without a shell wrapper.

Both operations are idempotent and safe to retry after a failed Job. A release
must create only one migration Job at a time and wait for both operations to
complete before rolling out application Pods; do not run migrations in an
initContainer on every replica. Missing connection configuration is a hard
failure. Neither image build nor application startup connects to or migrates a
database. Each long-running Next.js process starts its PostgreSQL World worker
through server instrumentation.

For local administration, the equivalent explicit commands remain available:

```bash
pnpm --dir apps/web db:migrate:apply
pnpm --dir apps/web workflow:db:bootstrap
```

Check the release payload without Docker with:

```bash
pnpm --dir apps/web release:migrator:check
```

With a reachable PostgreSQL instance, verify that two independent Node
processes observe the same durable Workflow stream:

```bash
pnpm --dir apps/web workflow:db:bootstrap
pnpm --dir apps/web workflow:smoke:multiprocess
```

Container probes are exposed at:

- `/api/health/live`: process liveness only.
- `/api/health/ready`: validates required runtime configuration and separately
  probes business PostgreSQL, Workflow PostgreSQL, and Redis. It never creates
  or migrates database schema.

## Run the complete local stack with Docker Compose

The Compose stack runs Open Agents, PostgreSQL, Redis, both explicit migration
jobs, and an OpenSandbox server backed by the local Docker Engine. Moonbridge or
another OpenAI Responses-compatible provider runs on the host.

The defaults match a local Moonbridge listener on port `38440`, so the stack can
start without an environment file:

```bash
docker compose up --build -d
docker compose ps
```

Open `http://127.0.0.1:3000`. Local authentication and OpenSandbox are enabled
in the production image at build time.

To override ports, the provider, model, or secrets:

```bash
cp .env.compose.example .env.compose
docker compose --env-file .env.compose up --build -d
```

PostgreSQL and Redis use host ports `5433` and `6380` by default to avoid
conflicting with common local services. OpenSandbox uses `8082`. Stop the stack
with `docker compose down`; add `--volumes` only when you also want to delete
the local databases and OpenSandbox state.

The OpenSandbox service mounts `/var/run/docker.sock` so it can create sibling
sandbox containers. This configuration is intended only for a trusted local
development machine.

For a multi-replica Kubernetes deployment, use the production-ready
[Open Agents Helm chart](deploy/helm/open-agents/README.md). It includes
availability and autoscaling defaults, security contexts, health probes,
controller-neutral ingress, honest external-service network policy defaults,
and ordered release migration Jobs backed only by an existing Secret.
Production release, recovery, database, queue, alerting, and incident procedures
are in the [Kubernetes operations runbook](docs/runbooks/kubernetes-operations.md).

## Deploy your own copy on Vercel

1. Fork this repo.
2. Import the repo into Vercel. Neon Postgres is auto-provisioned if you use the deploy button above.
3. Generate a secret for session signing:

   ```bash
   openssl rand -base64 32   # BETTER_AUTH_SECRET
   ```

4. Add env vars in Vercel project settings:

   ```env
   POSTGRES_URL=
   BETTER_AUTH_SECRET=
   ```

5. Deploy once to get a stable production URL.
6. Create a Vercel OAuth app with callback URL:

   ```text
   https://YOUR_DOMAIN/api/auth/callback/vercel
   ```

7. Add these env vars and redeploy:

   ```env
   NEXT_PUBLIC_VERCEL_APP_CLIENT_ID=
   VERCEL_APP_CLIENT_SECRET=
   ```

8. If you want the full GitHub-enabled coding-agent flow, create a GitHub App using:

   - Homepage URL: `https://YOUR_DOMAIN`
   - Callback URL: `https://YOUR_DOMAIN/api/auth/callback/github`
   - Setup URL: `https://YOUR_DOMAIN/api/github/app/callback`

   In the GitHub App settings:
   - use the GitHub App's Client ID and Client Secret for `NEXT_PUBLIC_GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET`
   - make the app public if you want org installs to work cleanly

9. Add the GitHub App env vars and redeploy.
10. Optionally add Redis/KV, `OPEN_AGENTS_RESOURCE_PROFILE=hobby` for Hobby-compatible resource defaults, the canonical production URL vars, and your own `VERCEL_SANDBOX_BASE_SNAPSHOT_ID` if you want fresh sandboxes to start from a preconfigured image.

## Local setup

1. Install dependencies:

   ```bash
   corepack enable
   pnpm install
   ```

2. Create your local env file:

   ```bash
   cp apps/web/.env.example apps/web/.env
   ```

3. Fill in the required values in `apps/web/.env`.
4. Start the app:

   ```bash
   pnpm web
   ```

If you already have a linked Vercel project, you can pull env vars locally with `vc env pull`.

## OAuth and integration setup

### Vercel OAuth

Authentication is handled by [Better Auth](https://www.better-auth.com/) with Vercel and GitHub as social providers. All auth routes are served from the `/api/auth/[...all]` catchall.

Create a Vercel OAuth app and use this callback:

```text
https://YOUR_DOMAIN/api/auth/callback/vercel
```

For local development, use:

```text
http://localhost:3000/api/auth/callback/vercel
```

Then set:

```env
NEXT_PUBLIC_VERCEL_APP_CLIENT_ID=...
VERCEL_APP_CLIENT_SECRET=...
```

### GitHub App

You do not need a separate GitHub OAuth app. Open Agents uses the GitHub App's OAuth credentials as a Better Auth social provider, plus the App's installation tokens for repo access.

Create a GitHub App for installation-based repo access and configure:

- Homepage URL: `https://YOUR_DOMAIN`
- Callback URL: `https://YOUR_DOMAIN/api/auth/callback/github`
- Setup URL: `https://YOUR_DOMAIN/api/github/app/callback`
- make the app public if you want org installs to work cleanly

For local development, use `http://localhost:3000` as the homepage URL, `http://localhost:3000/api/auth/callback/github` as the callback URL, and `http://localhost:3000/api/github/app/callback` as the setup URL.

Then set:

```env
NEXT_PUBLIC_GITHUB_CLIENT_ID=...   # GitHub App Client ID
GITHUB_CLIENT_SECRET=...           # GitHub App Client Secret
GITHUB_APP_ID=...
GITHUB_APP_PRIVATE_KEY=...
NEXT_PUBLIC_GITHUB_APP_SLUG=...
GITHUB_WEBHOOK_SECRET=...
```

`GITHUB_APP_PRIVATE_KEY` can be stored as the PEM contents with escaped newlines or as a base64-encoded PEM.

## Useful commands

```bash
pnpm web                    # run dev server
pnpm check                  # lint + format check
pnpm fix                    # lint + format fix
pnpm typecheck              # typecheck all packages
pnpm run ci                 # full CI: check, typecheck, tests, migration check
pnpm sandbox:snapshot-base  # refresh sandbox base snapshot
```

## Repo layout

```text
apps/web         Next.js app, workflows, auth, chat UI
packages/agent   agent implementation, tools, subagents, skills
packages/sandbox sandbox abstraction and Vercel sandbox integration
packages/shared  shared utilities
```
