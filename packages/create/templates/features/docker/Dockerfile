# {{name}}: the Kvesto server and its app in a container.
#   docker compose up --build        (settings come from .env)
FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production PORT=3000 KVESTO_DB=/data/kvesto.db
COPY package.json package-lock.json* pnpm-lock.yaml* yarn.lock* bun.lock* ./
RUN corepack enable && {{installProd}}
COPY . .
{{#if example}}
ENV KVESTO_SURVEYS_DIR=/app/surveys
{{/if}}
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "node_modules/@kvesto/server/dist/serve.js"]
