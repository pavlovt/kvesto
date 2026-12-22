# Kvesto, self-hosted: the API, the survey pages and the app (survey list, editor and results) on one port.
# Build:  docker build -t kvesto .
# Run:    docker run -p 3000:3000 -v kvesto-data:/data -e KVESTO_API_KEYS=change-me kvesto
FROM node:25-bookworm-slim@sha256:81db02c4b671288a03915da9534dbd54f96d0e7c24d80ccc54f5b36b2e684370 AS build
RUN corepack enable
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile && pnpm build
# The pg and mysql2 drivers are optional peers of the server (dev dependencies in the workspace); the image ships
# them so KVESTO_DATABASE_URL works. Then deploy only what the server needs at runtime into /app.
RUN node -e "const f='packages/server/package.json',p=JSON.parse(require('fs').readFileSync(f));for(const k of ['pg','mysql2']){p.dependencies[k]=p.devDependencies[k];delete p.devDependencies[k]}require('fs').writeFileSync(f,JSON.stringify(p,null,2))" \
 && pnpm --filter @kvesto/server deploy --prod --legacy /app
# The app page (/app) reads the editor and dashboard standalone bundles through node_modules.
RUN for p in editor dashboard; do \
      mkdir -p /app/node_modules/@kvesto/$p/dist \
      && cp packages/$p/package.json /app/node_modules/@kvesto/$p/ \
      && cp -r packages/$p/dist/standalone /app/node_modules/@kvesto/$p/dist/; \
    done

FROM node:25-bookworm-slim@sha256:81db02c4b671288a03915da9534dbd54f96d0e7c24d80ccc54f5b36b2e684370
# Debian fixes published since the base image was built. npm and corepack are not used at run time, and the packages
# bundled in npm are what a vulnerability scan finds most.
RUN apt-get update && apt-get upgrade -y && rm -rf /var/lib/apt/lists/* \
 && rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /opt/yarn-* \
 && rm -f /usr/local/bin/yarn /usr/local/bin/yarnpkg
ENV NODE_ENV=production \
    PORT=3000 \
    KVESTO_DB=/data/kvesto.db
WORKDIR /app
COPY --from=build --chown=node:node /app /app
RUN mkdir /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health/ready').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "dist/serve.js"]
