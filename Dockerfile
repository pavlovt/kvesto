# Kvesto, self-hosted: the API, the survey pages and the app (survey list, editor and results) on one port.
# Build:  docker build -t kvesto .
# Run:    docker run -p 3000:3000 -v kvesto-data:/data -e KVESTO_API_KEYS=change-me kvesto
FROM node:22-bookworm-slim AS build
RUN corepack enable
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile && pnpm build

FROM node:22-bookworm-slim
ENV NODE_ENV=production \
    PORT=3000 \
    KVESTO_DB=/data/kvesto.db
WORKDIR /repo
# The whole built workspace: the app page needs the editor and dashboard bundles next to the server.
COPY --from=build --chown=node:node /repo /repo
RUN mkdir /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "packages/server/dist/serve.js"]
