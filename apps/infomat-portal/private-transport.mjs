// Endpoints refer to the existing service-specific Docker bridges. Never use
// a hostname from a request, a redirect, or a user-provided catalog entry.
const endpoints = new Map([
  [3001, ['infomat-structured-output-3001', 3001]],
  [3088, ['infomat-u8-stock-order-query-3088', 3088]],
  [3090, ['infomat-process-review-review-1', 3090]],
  [3130, ['infomat-mdm-3000', 3130]],
  [5173, ['infomat-pmo-5173', 5173]],
  [9992, ['infomat-field-responsibility-review-1', 3093]],
  [9997, ['infomat-data-map-governance-map-1', 9997]],
  [9998, ['infomat-order-reconciliation-9998', 9998]],
  [9999, ['infomat-department-functions-9999', 8080]],
]);

export function transportFor(hostname, port, mode = process.env.PORTAL_PRIVATE_UPSTREAMS) {
  if (mode && !['apps', 'all'].includes(mode)) throw Error('Invalid private gateway configuration');
  if (!mode || hostname !== 'host.docker.internal' || (mode === 'apps' && port === 3130))
    return { hostname, port };
  const entry = endpoints.get(port);
  if (!entry) throw Error('Unregistered private application');
  return { hostname: entry[0], port: entry[1] };
}
