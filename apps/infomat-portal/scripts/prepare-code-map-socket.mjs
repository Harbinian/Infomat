// Run only in the isolated image build. Never edit the original viewer or snapshot.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const source = readFileSync('/opt/code-map/server.mjs', 'utf8');
assert.equal(
  createHash('sha256').update(source).digest('hex'),
  'c5f5fe562e3914c3f3d539e4ef13147431f5099c02d706372b43a7988002de60',
  'Unreviewed code map source'
);
const original = "8080,'0.0.0.0',()=>console.log('Infomat code map ready :8080')";
assert.equal(source.split(original).length, 2);
const text = source.replace(original, "'/run/infomat/map.sock',()=>console.error('Private code map ready')");
writeFileSync('./private-viewer.mjs', 'process.umask(0o077);\n' + text, { flag: 'wx' });
