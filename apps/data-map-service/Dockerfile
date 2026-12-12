# The build context contains only the files collected by prepare-image.mjs.
ARG NODE_RUNTIME=infomat-data-lineage-review-api:model-governance-20261130
FROM ${NODE_RUNTIME}
USER root
WORKDIR /opt/infomat
RUN install -d -o node -g node /data
COPY bundle/ ./
ENV DATA_MAP_DATA_DIR=/data
ENV DATA_MAP_MES_PROCESS_PATH=/opt/infomat/artifacts/data-map-service/mes-process/2026-12-02.v1/snapshot.json
USER node
CMD ["node","apps/data-map-service/server.mjs"]
