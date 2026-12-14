import path from 'node:path';
import { isIPv4 } from 'node:net';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../../', import.meta.url));
export const atlasDigest = 'e8feaa790e8d3333c4a96c6f88c22b517ba14a4a54049e2f434024e25d450976';
export const snapshotPaths = {
    CATALOG_PATH:'review-catalog.json', POSITION_CATALOG_PATH:'position-catalog.json',
    FIELD_CATALOG_PATH:'field-catalog-20261110.json', FIELD_ADDENDUM_PATH:'field-addendum-20261110.json',
    FIELD_EXTENSION_PATH:'field-extension-u8-20261112.json',FIELD_AUDIT_EXTENSION_PATH:'full-audit-20261112/catalog-v3/field-audit-extension.json',
    FIELD_PRESENTATION_PATH:'full-audit-20261112/catalog-v3/field-presentation.json', CATALOG_AUDIT_PATH:'full-audit-20261112/catalog-v3/catalog-audit.json',
    FIELD_USAGE_PATH:'field-usage-20261113/field-usage.json', CANDIDATE_CATALOG_PATH:'same-name-lineage-candidates-20261110.json',
    BATCH_PLANS_PATH:'collection-batches.json',OFFLINE_CATALOG_PATH:'review-content-20261114/offline-catalog.json',
    CONTEXT_PATH:'review-content-20261114/review-context.json',JSON_CATALOG_PATH:'json-review-20261115/json-fields-20261115.json',
    JSON_CATALOG_ADDENDUM_PATH:'json-addendum-20261118-joint-review/joint-review-fields.json',
    ARCHITECTURE_PATH:'architecture/sales-order-review.json',MATERIAL_ARCHITECTURE_PATH:'architecture/material-26112702.json'
  };

export function configureMap() {
  const port = Number(process.env.DATA_MAP_PORT || 19997);
  const matrixPort = Number(process.env.DATA_MAP_MATRIX_PORT || 9992);
  if (![port,matrixPort].every(n => Number.isInteger(n) && n > 0 && n <= 65535) || port === matrixPort) {
    throw new Error('请为地图和职责评审设置不同的有效端口。');
  }
  const sources = path.resolve(process.env.DATA_MAP_SNAPSHOTS || path.join(repo,'artifacts/data-lineage-review-service'));
  const dataDir = path.resolve(process.env.DATA_MAP_DATA_DIR || path.join(repo,'artifacts/data-map-service/candidate-data'));
  const siteDir = path.resolve(process.env.DATA_MAP_SITE_DIR || path.join(repo,'artifacts/data-map/docker-9997/terminology-context-20261125/site'));

  for (const [key, file] of Object.entries(snapshotPaths)) process.env['REVIEW_' + key] = path.join(sources,file);
  process.env.REVIEW_JSON_MATERIAL_BATCH_PATH = path.join(repo,'apps/data-lineage-review-service/joint-review-preparation-batch.json');
  process.env.DATA_MAP_EMBEDDED = '1';
  process.env.DATA_MAP_DATA_DIR = dataDir;
  process.env.REVIEW_DATA_DIR = dataDir;
  process.env.REVIEW_RESPONSIBILITY_ONLY = '0';
  const network = process.env.DATA_MAP_NETWORK || 'loopback';
  if (!['lan', 'loopback'].includes(network)) throw new Error('地图网络范围无效。');
  const publicIps = (process.env.DATA_MAP_PUBLIC_IPS || '').split(',').map(ip => ip.trim()).filter(Boolean);
  if (network === 'lan' && (!publicIps.length || publicIps.some(ip => !isIPv4(ip)))) {
    throw new Error('局域网运行需要配置实际宿主机 IPv4 地址。');
  }
  const hosts = new Set((network === 'lan' ? [...publicIps,'127.0.0.1','localhost'] : ['127.0.0.1','localhost'])
    .map(address => address + ':' + port));
  process.env.REVIEW_NETWORK = network === 'lan' ? 'all-ip' : 'local';
  process.env.REVIEW_HOST_PORT = String(port);
  delete process.env.REVIEW_PREVIEW_PORT;
  delete process.env.REVIEW_API_ORIGIN;
  const mesProcessPath = process.env.DATA_MAP_MES_PROCESS_PATH
    ? path.resolve(process.env.DATA_MAP_MES_PROCESS_PATH) : null;
  return {port,matrixPort,dataDir,siteDir,hosts,network,mesProcessPath,bind:network === 'lan' ? '0.0.0.0' : '127.0.0.1'};
}
