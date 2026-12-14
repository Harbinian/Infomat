FROM node:24-bookworm-slim

WORKDIR /app
RUN install -d -o node -g node /data
COPY server.mjs store.mjs catalog-reader.mjs http-interface.mjs candidates.mjs batch-report.mjs report-csv.mjs presentation.mjs catalog-audit.mjs field-usage.mjs review-context.mjs json-catalog.mjs lineage-graph.mjs lineage-review.mjs ./

ENV REVIEW_DATA_DIR=/data REVIEW_CATALOG_PATH=/catalog/review-catalog.json
COPY architecture-catalog.mjs architecture-review.mjs responsibility-routes.mjs ./
USER node
EXPOSE 3093
CMD ["node", "server.mjs"]
