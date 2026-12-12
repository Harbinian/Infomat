import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlatform } from '../platform.mjs';

test('保存已展示的快照，按件和期限校验草稿且隔离后续修改', async () => {
  let time = 0;
  const saved = [];
  const store = {savePreview:async (preview,actor) => {saved.push({preview,actor});return {id:'saved'};}};
  const platform = createPlatform(store,'seat',{clock:()=>time});
  const preview = {part:'SC42',target:'Q7',domains:[{name:'u8',rows:[{before:'Q1',after:'Q7'}]}]};
  const id = platform.remember(preview);
  preview.draftId = id;
  preview.domains[0].rows[0].before = 'later';
  await assert.rejects(platform.save('SC43',id),{status:409});
  assert.deepEqual(await platform.save('SC42',id),{id:'saved'});
  assert.equal(saved.length,1);
  assert.equal(saved[0].actor,'seat');
  assert.equal(saved[0].preview.domains[0].rows[0].before,'Q1');
  assert.equal(saved[0].preview.draftId,undefined);
  time += 30 * 60 * 1000;
  await assert.rejects(platform.save('SC42',id),{status:409});
  assert.equal(saved.length,1);
});
