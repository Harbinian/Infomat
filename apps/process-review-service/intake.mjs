import { createHash, randomUUID } from 'node:crypto';
import { crc32 } from 'node:zlib';
import { ReviewError } from './domain.mjs';
import { validateFacts } from './department-facts.cjs';

const hash = (value) => createHash('sha256').update(value).digest('hex');
const maxBytes = 10 * 1024 * 1024;
function ensure(ok, message, code = 'VALIDATION', status = 400) {
  if (!ok) throw new ReviewError(message, code, status);
}
function text(value, label, max = 2000) {
  ensure(
    typeof value === 'string' && value.trim() && value.length <= max && value.isWellFormed(),
    '请填写' + label + '，最多 ' + max + ' 字。'
  );
  return value.trim();
}
function allowed(actor, task) {
  return (
    actor.roles.includes('pmo') ||
    (actor.roles.includes('representative') && actor.department === task.department)
  );
}

export function filterIntake(state, actor) {
  state.intakeTasks = (state.intakeTasks || []).filter((t) => allowed(actor, t));
  if (!actor.roles.includes('pmo')) {
    const ids = new Set(state.intakeTasks.map((t) => t.id));
    state.audit = state.audit.filter(
      (row) => !row.operation.startsWith('intake.') || ids.has(row.detail.taskId)
    );
  }
}

export function intakeFiles(state) {
  return (state.intakeTasks ?? []).flatMap((task) => task.versions);
}

export function validateIntakeState(state) {
  if (state.intakeTasks === undefined) return;
  const ids = new Set();
  const unique = (id) => typeof id === 'string' && !ids.has(id) && ids.add(id);
  const valid =
    Array.isArray(state.intakeTasks) &&
    state.intakeTasks.every(
      (task) =>
        task &&
        unique(task.id) &&
        state.departments.includes(task.department) &&
        typeof task.title === 'string' &&
        Array.isArray(task.events) &&
        task.events.length &&
        task.events.at(-1)?.status === task.status &&
        ['assigned', 'submitted', 'returned', 'ready', 'transferred'].includes(task.status) &&
        Array.isArray(task.versions) &&
        (task.status === 'assigned') === !task.versions.length &&
        task.versions.every(
          (file) =>
            file &&
            unique(file.id) &&
            file.id.startsWith('draft-') &&
            /^[a-f0-9]{64}$/.test(file.sha256) &&
            file.sourcePath === 'intake/' + task.id + '/' + file.id &&
            Array.isArray(file.review) &&
            Number.isSafeInteger(file.bytes)
        ) &&
        (task.status !== 'transferred' ||
          (state.materials.some((m) => m.id === task.materialId) &&
            state.batches.some((b) => b.id === task.batchId)))
    );
  ensure(valid, '收稿记录不完整，请保留原数据并检查。', 'INVALID_STORAGE', 500);
}

function readFile(file) {
  const name = text(file?.name, 'JSON 文件名', 255);
  ensure(/\.json$/i.test(name) && !/[/\\:\x00-\x1f]/.test(name), '请选择单个 JSON 文件。');
  const rawText = file.content;
  ensure(
    typeof rawText === 'string' && rawText.isWellFormed() && Buffer.byteLength(rawText) <= maxBytes,
    '请提交不超过 10 MiB 的 UTF-8 文件。'
  );
  let doc;
  try {
    doc = JSON.parse(rawText.replace(/^\uFEFF/, ''));
  } catch {
    throw new ReviewError('文件不是有效的 JSON，请检查后重新提交。');
  }
  return { name, rawText, doc };
}

export function executeIntake(state, tx, actor, type, p, transfer) {
  const tasks = (state.intakeTasks ??= []);
  const at = new Date().toISOString();
  const actorId = actor.id;
  const pmo = actor.roles.includes('pmo');
  if (type === 'intake.assign') {
    ensure(pmo, '仅 PMO 可下达编制任务。', 'FORBIDDEN', 403);
    ensure(
      state.departments.includes(p.department) &&
        state.users.some((u) => u.department === p.department && u.roles.includes('representative')),
      '请选择有演练代表的负责部门。'
    );
    const due = p.due;
    ensure(
      typeof due === 'string' &&
        /^\d{4}-\d\d-\d\d$/.test(due) &&
        Number.isFinite(Date.parse(due)) &&
        new Date(due).toISOString().slice(0, 10) === due,
      '请选择有效的提交期限。'
    );
    const titles = text(p.titles, '流程清单', 20000)
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    ensure(
      titles.length <= 100 && titles.every((s) => s.length <= 180) && new Set(titles).size === titles.length,
      '每行一个流程，最多 100 行，每行最多 180 字，请去除重复行。'
    );
    const note = p.note ? text(p.note, '任务说明') : '';
    const assigned = titles.map((title) => ({
      id: 'task-' + randomUUID(),
      department: p.department,
      title,
      due,
      note,
      status: 'assigned',
      versions: [],
      events: [{ at, actorId, status: 'assigned', note }],
    }));
    tasks.push(...assigned);
    return { detail: { taskIds: assigned.map((t) => t.id) } };
  }
  const task = tasks.find((t) => t.id === p.taskId);
  ensure(task && allowed(actor, task), '任务不存在或当前身份无权查看。', 'NOT_FOUND', 404);
  const previous = task.versions.at(-1);
  ensure((previous?.id ?? '') === p.versionId, '稿件已经变化，请核对最新版本再操作。', 'INTAKE_CHANGED', 409);
  const event = { at, actorId, versionId: previous?.id ?? '' };
  if (type === 'intake.submit') {
    ensure(
      actor.roles.includes('representative') && actor.department === task.department,
      '请由负责部门代表交稿。',
      'FORBIDDEN',
      403
    );
    ensure(['assigned', 'returned'].includes(task.status), '当前任务不在待交稿或待补充状态。');
    const { name, rawText, doc } = readFile(p.file);
    const { errors, review } = validateFacts(doc);
    ensure(
      !errors.length,
      '请先修改文件。' +
        errors
          .slice(0, 3)
          .map((e) => e.path + ' ' + e.message)
          .join('；')
    );
    ensure(
      !previous || previous.processId === doc.process.id,
      '流程编号与上次来稿不同，请核对是否选错文件。'
    );
    const id = 'draft-' + randomUUID();
    const file = {
      id,
      name,
      sourcePath: 'intake/' + task.id + '/' + id,
      sha256: hash(rawText),
      bytes: Buffer.byteLength(rawText),
      processId: doc.process.id,
      processName: doc.process.name,
      revision: doc.revision,
      at,
      actorId,
      note: p.note ? text(p.note, '提交说明') : '',
      reviewCount: review.length,
      review: review
        .slice(0, 30)
        .map((item) => ({ path: item.path.slice(0, 180), message: item.message.slice(0, 500) })),
    };
    tx.putMaterial({ ...file, rawText });
    task.versions.push(file);
    event.versionId = id;
    task.status = 'submitted';
  } else {
    ensure(pmo, '仅 PMO 可办理审校。', 'FORBIDDEN', 403);
    if (type === 'intake.return' || type === 'intake.ready') {
      const back = type === 'intake.return';
      ensure(task.status === 'submitted' || (back && task.status === 'ready'), '请核对当前审校状态。');
      event.note = text(p.note, back ? '请部门补充的内容' : '审校说明');
      task.status = back ? 'returned' : 'ready';
    } else if (type === 'intake.transfer') {
      ensure(task.status === 'ready', '请先完成审校。');
      const { name, rawText, doc } = readFile(p.file);
      ensure(
        ['process-governance-v8', 'process-governance-v9'].includes(doc?.schema_version) &&
          typeof doc.process?.process_ref === 'string' &&
          doc.process.process_ref.trim() &&
          typeof doc.process?.process_name === 'string' &&
          doc.process.process_name.trim() &&
          Array.isArray(doc.behaviors) &&
          doc.behaviors.length,
        '请选择已审校的 V8/V9 流程文件，不能直接使用部门基础稿。'
      );
      event.note = text(p.note, '转入说明');
      const linked = transfer(task, name, rawText);
      Object.assign(task, linked);
      Object.assign(event, linked);
      task.status = 'transferred';
    } else throw new ReviewError('未知的收稿操作。', 'UNKNOWN_COMMAND');
  }
  task.events.push({ ...event, status: task.status });
  return {
    detail: {
      taskId: task.id,
      versionId: event.versionId,
      status: task.status,
      ...(task.materialId ? { materialId: task.materialId, batchId: task.batchId } : {}),
    },
  };
}

// ZIP "store" preserves original UTF-8 bytes, including a possible BOM. Never use a client path.
function pack(entries) {
  const files = [],
    directory = [];
  let offset = 0;
  for (const { name, bytes } of entries) {
    const key = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(33, 12);
    local.writeUInt32LE(crc32(bytes), 14);
    local.writeUInt32LE(bytes.length, 18);
    local.writeUInt32LE(bytes.length, 22);
    local.writeUInt16LE(key.length, 26);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50);
    record.writeUInt16LE(20, 4);
    local.copy(record, 6, 4);
    record.writeUInt32LE(offset, 42);
    files.push(local, key, bytes);
    directory.push(record, key);
    offset += local.length + key.length + bytes.length;
  }
  const central = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...files, central, end]);
}

export async function downloadDrafts(store, state, ids, bulk) {
  ensure(
    Array.isArray(ids) && ids.length > 0 && ids.length <= 100 && ids.length === new Set(ids).size,
    '每次请选择 1 至 100 份不同的稿件。'
  );
  const files = new Map();
  for (const task of state.intakeTasks) for (const file of task.versions) files.set(file.id, { task, file });
  let size = 0;
  const selected = ids.map((id) => {
    const item = files.get(id);
    ensure(item, '来稿不存在或当前身份无权下载。', 'NOT_FOUND', 404);
    size += item.file.bytes;
    return item;
  });
  ensure(size <= 64 * 1024 * 1024, '总大小超过 64 MiB，请分批下载。');
  const entries = [],
    index = [];
  for (const { file, task } of selected) {
    const bytes = Buffer.from((await store.material(file.id)).rawText);
    ensure(hash(bytes) === file.sha256, '原件校验失败，请核对存储。', 'INTEGRITY', 500);
    if (!bulk) return { bytes, name: file.name };
    const name = String(entries.length + 1).padStart(3, '0') + '-' + file.name.replace(/[<>:"/\\|?*]/g, '_');
    entries.push({ name, bytes });
    index.push({
      name,
      original: file.name,
      department: task.department,
      title: task.title,
      taskId: task.id,
      versionId: file.id,
      revision: file.revision,
      sha256: file.sha256,
    });
  }
  entries.push({ name: 'index.json', bytes: Buffer.from(JSON.stringify(index, null, 2)) });
  return { name: 'department-drafts.zip', bytes: pack(entries) };
}
