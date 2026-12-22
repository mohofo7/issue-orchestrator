# syntax=docker/dockerfile:1

# ---- build ----
FROM node:22-slim AS build
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN pnpm exec tsc -p tsconfig.build.json && pnpm prune --prod

# ---- run ----
FROM node:22-slim
# git is needed by the build agent's sandbox to clone and push.
RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && mkdir /data
WORKDIR /app
ENV NODE_ENV=production PORT=3000 ISSUEORCHESTRATOR_DATABASE_URL=sqlite:/data/issueorchestrator.db
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json docker-entrypoint.sh ./
# Mount a volume at /data to keep the dashboard's SQLite database. Workspaces go to /tmp.
# The entrypoint makes /data writable, then drops root and runs as the "node" user.
ENTRYPOINT ["/app/docker-entrypoint.sh"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/entry/server.js"]
