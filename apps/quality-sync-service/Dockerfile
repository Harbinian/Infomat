FROM node:24.22.1-bookworm-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev --omit=optional --ignore-scripts --no-audit --no-fund && npm cache clean --force
COPY *.mjs ./
COPY scripts/ ./scripts/
COPY public/ ./public/
USER node
EXPOSE 3010
CMD ["node", "scripts/docker-platform.mjs"]
