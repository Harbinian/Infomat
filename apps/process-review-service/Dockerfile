FROM node:24-bookworm-slim

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
    && install -d -o node -g node /data

COPY domain.mjs joint-review.mjs review-paths.mjs opinion-attribution.mjs server.mjs store.mjs topics.mjs review-context.mjs review-round.mjs frontend-release.mjs ./
COPY mysql-store.mjs pmo-archive.mjs intake.mjs department-facts.cjs ./
COPY config/department-options.json config/organization-catalog.json ./config/
COPY public ./public

ENV REVIEW_BIND_HOST=0.0.0.0 \
    REVIEW_DATA_DIR=/data
USER node
EXPOSE 3090
CMD ["node", "server.mjs"]
