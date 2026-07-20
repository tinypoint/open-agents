# syntax=docker/dockerfile:1.7

FROM node:24-bookworm-slim AS base

ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH

RUN corepack enable
WORKDIR /app

FROM base AS dependencies

COPY . .
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    pnpm install --frozen-lockfile

FROM dependencies AS builder

ARG NEXT_PUBLIC_LOCAL_AUTH_ENABLED=false
ARG NEXT_PUBLIC_SANDBOX_PROVIDER=vercel
ENV NEXT_PUBLIC_LOCAL_AUTH_ENABLED=$NEXT_PUBLIC_LOCAL_AUTH_ENABLED
ENV NEXT_PUBLIC_SANDBOX_PROVIDER=$NEXT_PUBLIC_SANDBOX_PROVIDER
ENV NEXT_TELEMETRY_DISABLED=1
RUN pnpm --filter web build

FROM dependencies AS migrator-builder

# Produce an isolated production dependency graph from the frozen lockfile.
# Reuse the install store so a cold image layer can deploy fully offline.
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    pnpm --config.inject-workspace-packages=true \
    --filter web deploy --prod --offline /migrator

WORKDIR /migrator

# Fail the image build if either application's migration payload was pruned.
RUN node scripts/check-migrator-artifacts.ts

FROM base AS migrator

ENV NODE_ENV=production

WORKDIR /app

COPY --from=migrator-builder --chown=node:node /migrator ./

USER node

ENTRYPOINT ["node", "scripts/release-migrate.ts"]
CMD ["app"]

FROM node:24-bookworm-slim AS runtime

ENV HOSTNAME=0.0.0.0
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000

WORKDIR /app

COPY --from=builder --chown=node:node /app/apps/web/.next/standalone ./
COPY --from=builder --chown=node:node /app/apps/web/.next/static ./apps/web/.next/static
COPY --from=builder --chown=node:node /app/apps/web/public ./apps/web/public

USER node
EXPOSE 3000

CMD ["node", "apps/web/server.js"]
