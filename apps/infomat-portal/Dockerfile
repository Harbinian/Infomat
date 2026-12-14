FROM node:24.22.1-bookworm-slim@sha256:be8204d4bd327363357f532187b752ff62759c31bedf98e9e18fc08c9cbd605c
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
# Only the public assets and runtime modules allowed by .dockerignore.
COPY . ./
ENV PORTAL_PORT=8080 PORTAL_BIND_HOST=0.0.0.0 PORTAL_PROBE_HOST=host.docker.internal
USER node
EXPOSE 8080
CMD ["node", "server.mjs"]
