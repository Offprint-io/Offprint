# Offprint, self-hosted. See docs/SELF-HOSTING.md.
#
#   docker compose up -d        (app + Postgres + migrations + cron)
#
# NEXT_PUBLIC_* values are baked into the browser bundle at build time, so
# the Clerk publishable key is a build argument as well as a runtime variable.

FROM node:24-alpine AS base
RUN corepack enable
WORKDIR /app

FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile

# Applies database migrations, then exits (the `migrate` service).
FROM deps AS migrate
COPY drizzle.config.ts ./
COPY tsconfig.json ./
COPY lib ./lib
CMD ["pnpm", "exec", "drizzle-kit", "migrate"]

FROM deps AS build
COPY . .
ARG NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY
ARG SITE_URL
ENV NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=$NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY \
    NEXT_PUBLIC_CLERK_SIGN_IN_URL=/sign-in \
    NEXT_PUBLIC_CLERK_SIGN_UP_URL=/sign-up \
    SITE_URL=$SITE_URL \
    BUILD_STANDALONE=1 \
    NEXT_TELEMETRY_DISABLED=1
RUN pnpm build

FROM node:24-alpine AS app
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
RUN addgroup -S offprint && adduser -S offprint -G offprint
COPY --from=build --chown=offprint:offprint /app/.next/standalone ./
COPY --from=build --chown=offprint:offprint /app/.next/static ./.next/static
COPY --from=build --chown=offprint:offprint /app/public ./public
COPY --from=build --chown=offprint:offprint /app/assets/fonts ./assets/fonts
USER offprint
EXPOSE 3000
CMD ["node", "server.js"]
