import { architectureCatalog } from './architecture-catalog.mjs';
import { ReviewError, fieldId } from './store.mjs';

export async function architectureReview(store, fields, query, submission) {
  const snapshot = await architectureCatalog(query.get('model'));
  if (!snapshot) throw new ReviewError(404, '未找到已登记的模型。');
  const { data, digest } = snapshot;
  if (query.get('digest') !== digest) throw new ReviewError(409, '模型依据已更新，请保留填写并重新打开最新模型。');
  const kind = query.get('kind'), id = query.get('id');
  const collection = { system: data.systems, element: data.elements, relation: data.relations }[kind];
  const subject = Array.isArray(collection) && collection.find(row => row.id === id);
  if (!subject) throw new ReviewError(404, '模型中不存在此评审对象。');
  const item = 'ARCH:' + JSON.stringify([kind, id]);
  const elementName = id => data.elements.find(row => row.id === id)?.name || id;
  const title = kind === 'relation' ? elementName(subject.source) + ' / ' + elementName(subject.target) : subject.name;
  if (submission === undefined) {
    let matrixField = null;
    if (kind === 'element' && subject.type === 'field') {
      const table = data.elements.find(row => row.id === subject.tableId);
      const system = data.systems.find(row => row.id === subject.systemId);
      const candidate = fieldId(system?.name, table?.code, subject.code);
      if (fields.has(candidate)) matrixField = candidate;
    }
    return { title, matrixField, history: store.history(item, digest) };
  }
  if (!submission || !Number.isSafeInteger(submission.expectedVersion) || submission.expectedVersion < 0 ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(submission.submissionId || '')) {
    throw new ReviewError(400, '版本或提交编号无效。');
  }
  const record = { datasetId: data.datasetId, subjectKind: kind, subjectId: id, title };
  for (const [key,limit] of [['reviewer',100],['evidence',3000],['question',3000],['decision',3000]]) {
    if (typeof submission[key] !== 'string' || submission[key].length > limit) throw new ReviewError(400, '填写内容缺失或过长。');
    record[key] = submission[key].trim();
  }
  if (!record.reviewer || !(record.evidence || record.question || record.decision)) throw new ReviewError(400, '请填写记录人，并填写依据、待核问题或评审结论。');
  if (record.decision && !record.evidence) throw new ReviewError(400, '记录结论时请一并填写依据。');
  store.registerCatalog({ digest, catalog: data });
  return { review: store.save(item, { ...submission, record }, digest) };
}
