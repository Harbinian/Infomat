import { join } from 'node:path';
import { configureMap } from './config.mjs';
import { migrateHistory } from './migrate-history.mjs';

const [source,flag]=process.argv.slice(2);
if(!source || !['--check','--apply'].includes(flag)) throw new Error('用法：node prepare-storage.mjs <只读离线备份> --check|--apply');
const {dataDir}=configureMap();
const {reviewContextForMap}=await import('../data-lineage-review-service/server.mjs');
reviewContextForMap.store.close();
console.log(JSON.stringify(migrateHistory(source,join(dataDir,'review.sqlite'),{apply:flag==='--apply'})));
