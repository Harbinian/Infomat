import { element } from '/foundation/ui.js';
import { bindPrimaryShortcut } from '/workspace-ui.js';

const $ = (id) => document.getElementById(id);
const states = {
  DRAFT: '草稿',
  PENDING_REVIEW: '待审核',
  APPROVED_QUEUED: '审核通过待下发',
  REJECTED: '已驳回',
  EXECUTING: '中台执行中',
  COMPLETED: '已完成',
  FAILED_CONFLICT: '并发冲突失败',
  FAILED_SYSTEM: '系统异常',
};
const threeStep = (ticket) => ticket.workflow === 'APPLICANT_DIGITAL_GM_V1';
const approvalSteps = [
  { stage: 'DRAFT', action: 'submit', label: '申请人提交', pending: '待提交' },
  { stage: 'DIGITAL', action: 'assess', label: '数字工程室审核', pending: '待审核' },
  { stage: 'GM', action: 'approve', label: '总经理终审', pending: '待终审' },
];
const errors = {
  CHANGE_DISABLED: '数据库数据更正服务尚未开启。',
  CHANGE_READ_ONLY: '更正服务已暂停办理。请保留当前材料，恢复后刷新工单再操作。',
  CLIENT_IP_REQUIRED: '登录入口未提供可核验的客户端地址，暂不能提交。请联系信息化专员核对登录配置。',
  UNAUTHENTICATED: '请通过授权入口登录后再访问。',
  FORBIDDEN: '当前身份无权办理此项业务，请核对岗位和部门授权。',
  TABLE_FORBIDDEN: '本次申请的业务表不在当前授权范围内。',
  MISSING_OWNERS: '业务归口部门尚未明确，请联系目录维护人员核实。',
  CONFIRMATION_REQUIRED: '请核实并勾选本环节的确认事项。',
  INVALID_POLICY_OPTION: '办理条件已变化，请重新核对当前环节的选项。',
  INVALID_INPUT: '请检查必填项、字段范围和证明材料。',
  INVALID_INTERVAL: '开始时间不能晚于结束时间。',
  INVALID_VALUE: '请核对拟更正值的类型和范围。',
  STALE_SNAPSHOT: '原值快照已过期或已变化，请重新读取记录。',
  INVALID_SNAPSHOT: '无法核对原值，请重新读取记录。',
  STALE_TICKET: '工单已更新，请刷新工单后核对最新内容。',
  STALE_CATALOG: '数据目录已更新，请按最新目录重新核对业务表和更正字段。',
  FOLLOWUP_SCOPE: '关联申请应使用原单的业务表、记录和字段。',
  INVALID_WINDOW: '请核对执行窗口的起止时间，结束时间应晚于当前时间。',
  OUTSIDE_EXECUTION_WINDOW: '当前不在获准的执行窗口内。',
  WINDOW_CLOSED: '执行窗口已结束，请重新评估。',
  EVIDENCE_REQUIRED: '请补齐本环节要求的凭证。',
  ATTACHMENT_REQUIRED: '此项更正需要附加凭证。',
  DAAS_UNAVAILABLE: '暂时无法连接数据中台，请稍后重试。',
  EXPORT_LIMIT: '导出上限为 5000 条，请缩小查询范围。',
  UNCHANGED_VALUE: '拟更正值与当前值相同，请重新核对。',
  FILE_TOO_LARGE: '请上传非空且不超过 5 MiB 的文件。',
};
const clock = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});
const dateTime = (value) =>
  value != null && Number.isFinite(+new Date(value)) ? clock.format(new Date(value)) : '—';
const caption = (actor) => [actor.name || actor.id, actor.department].join(' · ');
const optionLabel = (options, value) => options?.find((o) => o.value === value)?.label ?? value;
const options = (data) => Object.entries(data).map(([value, label]) => ({ value, label }));
const choice = (item) => ({ value: item.id, label: item.name + ' · ' + item.id });
const ticketPath = (t) => '/tickets/' + encodeURIComponent(t.id);
const toQuery = (params) => new URLSearchParams(params).toString();

let catalog,
  expiresAt,
  busy = false,
  draftDirty = false,
  decisionDirty = false;
let currentDraft, snapshot, selectedTable, selectedField, draftTrace;
let listPage = 1,
  mine = false,
  listFilter = {};
const session = new AbortController();
let catalogTimer,
  watching = false;
const tableFor = (id) => catalog.tables.find((t) => t.id === id);
const fieldFor = (table, id) => table?.fields.find((f) => f.id === id);
const valueFor = (field, value) =>
  value === null ? '空值' : (optionLabel(catalog.enums[field?.enum_ref], value) ?? '—');

function button(text, run, className) {
  const node = element('button', `ui-button ${className || ''}`, text);
  node.type = 'button';
  node.onclick = run;
  return node;
}
function populate(select, choices, placeholder = '请选择', value = '') {
  select.replaceChildren(new Option(placeholder, ''), ...choices.map((o) => new Option(o.label, o.value)));
  select.value = value;
  if (select.selectedIndex < 0) select.selectedIndex = 0;
}
function status(state) {
  const badge = element('span', 'state', states[state] || '待核实');
  badge.dataset.state = state;
  return badge;
}
function notice(text = '', error = false) {
  if (session.signal.aborted) return;
  const node = $($('detail').open ? 'detail-message' : 'message');
  node.hidden = !text;
  node.textContent = text;
  node.classList.toggle('error', error);
  node.classList.toggle('ui-error', error);
}

function sameAccess(a, b) {
  const sameSet = (left, right) =>
    Array.isArray(left) &&
    Array.isArray(right) &&
    left.length === right.length &&
    left.every((value) => right.includes(value));
  return (
    a.id === b?.id &&
    a.department === b.department &&
    a.line === b.line &&
    sameSet(a.roles, b.roles) &&
    sameSet(a.tables, b.tables)
  );
}
// A new principal must start with a new document. Never replay this user's pending work.
function endSession() {
  if (session.signal.aborted) return;
  session.abort();
  clearTimeout(catalogTimer);
  clearTimeout(timer);
  pendingSearch?.abort();
  pendingSnapshot?.abort();
  draftDirty = decisionDirty = false;
  catalog = currentDraft = snapshot = selectedTable = selectedField = draftTrace = undefined;
  listFilter = {};
  for (const form of document.forms) form.reset();
  $('detail').close();
  $('detail').remove();
  $('identity').textContent = '';
  // The document-level shortcut listeners retain these two input elements.
  $('ticket-id').remove();
  $('table-query').remove();
  const alert = element(
    'div',
    'load-state',
    '无法继续核验当前账号或办理权限，本页内容已清除。请重新通过门户进入。如刚提交过，请先核对台账。'
  );
  alert.dataset.state = 'error';
  alert.setAttribute('role', 'alert');
  document.querySelector('main').replaceChildren(alert);
}

// crypto.randomUUID is unavailable on some LAN origins.
function traceId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}
async function request(path, { body, signal, trace = traceId(), binary = false } = {}) {
  session.signal.throwIfAborted();
  // Recheck before uploading, writing or downloading even within the metadata cache lifetime.
  if (body !== undefined || binary) await request('/catalog', { trace });
  const headers = { 'X-Trace-Id': trace };
  const guard = AbortSignal.any([session.signal, signal || AbortSignal.timeout(30000)]);
  const init = { headers, signal: guard, cache: 'no-store', redirect: 'error' };
  if (body !== undefined) {
    headers['X-Change-Request'] = '1';
    headers['Content-Type'] = body instanceof File ? 'application/octet-stream' : 'application/json';
    init.method = 'POST';
    init.body = body instanceof File ? body : JSON.stringify(body);
  }
  const response = await fetch('/api/changes' + path, init);
  if (response.status === 401 || (path === '/catalog' && response.status === 403)) endSession();
  guard.throwIfAborted();
  if (!response.ok) {
    const error = (await response.json().catch(() => ({}))).error;
    if (response.status === 503 && error === 'ASSIGNMENTS_UNAVAILABLE') endSession();
    throw Object.assign(new Error(error), { status: response.status });
  }
  const data = await (binary ? response.blob() : response.json());
  if (path === '/catalog' && catalog && !sameAccess(catalog.actor, data.actor)) endSession();
  guard.throwIfAborted();
  return data;
}
function message(error, writing = false) {
  if (Object.hasOwn(errors, error.message)) return errors[error.message];
  if (writing && (!error.status || error.status >= 500))
    return '未收到明确的办理结果。请先查询台账或刷新工单，核实后再操作。';
  return (
    {
      401: errors.UNAUTHENTICATED,
      403: errors.FORBIDDEN,
      404: '未找到记录，请核对编号。',
      409: '记录、目录或办理环节已变化，请重新读取并核对。',
      413: errors.FILE_TOO_LARGE,
      422: '请核对当前环节的办理条件、填写内容和凭证。',
    }[error.status] || '未能读取数据，请稍后重试。'
  );
}
async function run(job, writing = false) {
  if (busy || session.signal.aborted) return;
  busy = true;
  const main = document.querySelector('main');
  const dialog = $('detail');
  main.inert = dialog.inert = true;
  notice(writing ? '正在提交，请稍候…' : '');
  try {
    await job();
  } catch (error) {
    notice(message(error, writing), true);
  } finally {
    busy = false;
    main.inert = dialog.inert = false;
  }
}
async function download(path, name) {
  const blob = await request(path, { binary: true });
  const link = element('a', '');
  const url = URL.createObjectURL(blob);
  link.href = url;
  link.download = name;
  link.click();
  const release = () => {
    URL.revokeObjectURL(url);
    session.signal.removeEventListener('abort', release);
  };
  session.signal.addEventListener('abort', release, { once: true });
  setTimeout(release, 30000);
}

async function loadCatalog(force = false) {
  if (!force && Date.now() < expiresAt) return;
  installCatalog(await request('/catalog'));
}
function installCatalog(data) {
  catalog = data;
  expiresAt = Date.now() + data.ttl_ms;
  const note = { preview: ' · 只读预览', drain: ' · 已停发，仅对账' }[data.mode] || '';
  $('identity').textContent = caption(data.actor) + note;
  $('create').hidden = !data.can_create || !$('editor').hidden;
  populate($('filter-table'), data.tables.map(choice), '全部业务表', $('filter-table').value);
  populate($('filter-state'), options(states), '全部状态', $('filter-state').value);
  populate($('filter-reason'), data.reasons, '全部原因', $('filter-reason').value);
}
function domains() {
  return [...new Set(catalog.tables.map((t) => t.domain))].map((value) => ({ value, label: value }));
}
// Never silently substitute a newer record for the one the applicant reviewed.
async function watchCatalog(force = false) {
  if (watching || !catalog || session.signal.aborted) return;
  clearTimeout(catalogTimer);
  watching = true;
  try {
    if (document.hidden || (!force && Date.now() < expiresAt)) return;
    const prior = catalog;
    const next = await request('/catalog');
    if (prior !== catalog) return;
    if (prior.version === next.version && prior.mode === next.mode && prior.actor.name === next.actor.name) {
      expiresAt = Date.now() + next.ttl_ms;
      return;
    }
    // Authorization was checked above. Defer only the UI refresh while a decision is in progress.
    if (busy || $('detail').open) return;
    installCatalog(next);
    if ($('editor').hidden) return;
    $('version').textContent = '目录版本 ' + catalog.version;
    populate($('domain'), domains(), '全部业务域', $('domain').value);
    populate($('reason'), catalog.reasons, '请选择原因', $('reason').value);
    matchTables();
    if (!selectedTable) return;
    selectedTable = tableFor(selectedTable.id);
    const fieldId = $('field').value;
    populate($('field'), selectedTable.fields.map(choice), '请选择更正字段', fieldId);
    if (snapshot) {
      snapshot.recheck = true;
      snapshot.values = {};
      $('before').textContent = '请重新读取';
      const field = fieldFor(selectedTable, fieldId);
      if (field?.enum_ref && $('after')?.tagName === 'SELECT') {
        populate($('after'), catalog.enums[field.enum_ref], '请选择', $('after').value);
      }
      notice('目录已更新。请重新读取所选记录，核对原值和拟更正值后再保存。', true);
    }
  } catch (error) {
    if (!session.signal.aborted && !busy && !$('detail').open) notice(message(error), true);
  } finally {
    watching = false;
    if (!session.signal.aborted)
      catalogTimer = setTimeout(watchCatalog, Math.max(1000, expiresAt - Date.now(), catalog.ttl_ms / 10));
  }
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) watchCatalog(true);
});
window.addEventListener('pageshow', (event) => {
  if (event.persisted) watchCatalog(true);
});
function paginate(node, total, page, size, go) {
  const pages = Math.max(1, Math.ceil(total / size));
  const prev = button('上一页', () => go(page - 1));
  const next = button('下一页', () => go(page + 1));
  prev.disabled = page <= 1;
  next.disabled = page >= pages;
  node.replaceChildren('共 ' + total + ' 条 · ' + page + ' / ' + pages + ' 页', prev, next);
}
function filters() {
  const result = mine ? { mine: '1' } : {};
  for (const [key, value] of new FormData($('filters'))) {
    if (!value.trim()) continue;
    result[key] = ['from', 'to'].includes(key) ? new Date(value + '+08:00').toISOString() : value.trim();
  }
  if (result.from && result.to && result.from > result.to) throw new Error('INVALID_INTERVAL');
  return result;
}
function ticketRow(ticket) {
  const { payload: p, applicant } = ticket;
  const table = tableFor(p.table);
  const open = () => run(() => viewTicket(ticket));
  const row = element('tr', '');
  for (const content of [
    [button(ticket.id, open, 'link identifier')],
    [applicant.name || applicant.id, element('small', '', applicant.department)],
    [table?.name || p.table, element('small', '', p.record_id)],
    [fieldFor(table, p.field)?.name || p.field],
    [optionLabel(catalog.reasons, p.reason)],
    [status(ticket.state)],
    [ticket.stage_label || '—'],
    [dateTime(ticket.created_at)],
    [button('查看', open)],
  ]) {
    const cell = element('td', '');
    cell.append(...content);
    row.append(cell);
  }
  return row;
}
async function list(page = 1) {
  const size = 10;
  const query = page === 1 ? filters() : listFilter;
  $('rows').replaceChildren();
  $('pages').replaceChildren();
  $('empty').hidden = false;
  $('empty').textContent = '正在查询工单…';
  try {
    await loadCatalog();
    const { items, total } = await request('/tickets?' + toQuery({ ...query, page, size }));
    listPage = page;
    listFilter = query;
    $('rows').replaceChildren(...items.map(ticketRow));
    $('empty').hidden = items.length > 0;
    const filtered = Object.keys(query).some((k) => k !== 'mine');
    $('empty').replaceChildren(
      element('strong', '', filtered ? '没有符合条件的工单' : mine ? '暂无待办' : '暂无更正申请'),
      filtered
        ? '调整查询条件后重试。'
        : mine
          ? '需要您办理的工单会出现在这里。'
          : catalog.can_create
            ? '选择“新建更正申请”，从数据目录定位要更正的记录。'
            : '当前权限范围内没有可见工单。'
    );
    if (total || page > 1) paginate($('pages'), total, page, size, (n) => run(() => list(n)));
  } catch (error) {
    if (!session.signal.aborted) $('empty').textContent = '未取得工单列表，请重新查询。';
    throw error;
  }
}
function scope(assigned) {
  mine = assigned;
  $('mine').setAttribute('aria-pressed', String(mine));
  $('all').setAttribute('aria-pressed', String(!mine));
  $('filters').reset();
  run(() => list());
}
$('mine').onclick = () => scope(true);
$('all').onclick = () => scope(false);
$('clear').onclick = () => scope(mine);
$('filters').onsubmit = (event) => {
  event.preventDefault();
  run(() => list());
};
$('export').onclick = () => run(() => download('/export?' + toQuery(filters()), 'changes.csv'));
bindPrimaryShortcut($('ticket-id'));
bindPrimaryShortcut($('table-query'));

function fieldControl(spec, value) {
  const label = element('label', '');
  const control = spec.type === 'select' ? element('select', 'ui-input') : element('input', 'ui-input');
  control.name = spec.id;
  control.required = !!spec.required;
  if (spec.type === 'select') populate(control, spec.options, '请选择', value);
  else {
    control.type = spec.type;
    if (spec.type === 'checkbox') {
      control.checked = value === true;
      label.className = 'check';
      label.append(control, spec.label);
      return label;
    }
    if (spec.type === 'file') {
      if (value) {
        control.required = false;
        control.dataset.saved = value;
      }
      control.onchange = () => {
        const file = control.files[0];
        control.setCustomValidity(
          file && (!file.size || file.size > 5 * 1024 ** 2) ? errors.FILE_TOO_LARGE : ''
        );
        control.reportValidity();
      };
    } else {
      if (value != null) control.value = value;
      if (spec.min != null) control.min = spec.min;
      if (spec.max != null) control.max = spec.max;
    }
  }
  label.append(spec.label, control);
  if (control.dataset.saved) label.append(element('small', '', '已关联凭证。重新选文件可替换。'));
  return label;
}
function dynamicFields(node, specs, values = {}) {
  node.replaceChildren(...specs.map((spec) => fieldControl(spec, values[spec.id])));
}
async function inputValue(control, trace) {
  if (control.type === 'checkbox') return control.checked;
  if (control.type === 'file') {
    const file = control.files[0];
    if (!file) return control.dataset.saved;
    const { file_hash } = await request('/files', { body: file, trace });
    return file_hash;
  }
  return control.type === 'number' ? control.valueAsNumber : control.value;
}
async function inputsFor(node, trace) {
  const values = Object.create(null);
  for (const input of node.querySelectorAll('input, select'))
    values[input.name] = await inputValue(input, trace);
  return values;
}

let timer, pendingSearch, pendingSnapshot;
function cancelSearch() {
  clearTimeout(timer);
  pendingSearch?.abort();
  $('records').replaceChildren();
  $('record-pages').replaceChildren();
  $('record-notice').textContent = '';
}
function clearRecord() {
  pendingSnapshot?.abort();
  snapshot = null;
  $('record').textContent = '请从左侧选择';
  $('refresh').disabled = true;
  $('field').disabled = true;
  $('field').value = '';
  showValue();
}
function selectTable(id) {
  cancelSearch();
  selectedTable = tableFor(id);
  $('record-query').disabled = !selectedTable || !!currentDraft?.followup;
  $('record-query').value = '';
  populate($('field'), selectedTable?.fields.map(choice) || [], '请选择更正字段');
  clearRecord();
  if (selectedTable && !currentDraft?.followup) scheduleSearch();
}
function matchTables(value = $('table').value) {
  const q = $('table-query').value.trim().toLowerCase();
  const domain = $('domain').value;
  const tables = catalog.tables.filter(
    (t) => (!domain || t.domain === domain) && [t.name, t.id].some((label) => label.toLowerCase().includes(q))
  );
  populate($('table'), tables.map(choice), tables.length ? '请选择业务表' : '没有匹配的业务表', value);
  if (selectedTable?.id !== $('table').value) selectTable($('table').value);
}
function scheduleSearch(page = 1) {
  cancelSearch();
  if (!selectedTable) return;
  $('record-notice').textContent = '正在检索记录…';
  timer = setTimeout(async () => {
    const size = 4;
    const params = { table: selectedTable.id, q: $('record-query').value.trim(), page, size };
    const signal = (pendingSearch = new AbortController()).signal;
    try {
      const { items, total } = await request('/records?' + toQuery(params), { trace: draftTrace, signal });
      if (signal.aborted) return;
      $('record-notice').textContent = items.length
        ? '选择记录后，核对右侧只读快照。'
        : '未找到记录，请核对检索条件。';
      $('records').replaceChildren(
        ...items.map((item) => {
          const text = item.label?.includes(item.record_id)
            ? item.label
            : [item.record_id, item.label].filter(Boolean).join(' · ');
          const record = button(text, () => readRecord(item.record_id));
          record.dataset.id = item.record_id;
          record.setAttribute('aria-pressed', String(item.record_id === snapshot?.record_id));
          return record;
        })
      );
      if (total > size) paginate($('record-pages'), total, page, size, scheduleSearch);
    } catch (error) {
      if (!signal.aborted) $('record-notice').textContent = message(error);
    }
  }, 300);
}
async function readRecord(id, prior) {
  const fieldId = prior?.field || $('field').value;
  const keepValue = snapshot?.record_id === id ? $('after')?.value : undefined;
  clearRecord();
  const signal = (pendingSnapshot = new AbortController()).signal;
  $('record').textContent = '读取中…';
  for (const button of $('records').children) button.setAttribute('aria-pressed', 'false');
  const table = selectedTable.id;
  try {
    const data = await request('/snapshot?' + toQuery({ table, record_id: id }), {
      signal,
      trace: draftTrace,
    });
    if (signal.aborted) return;
    if (data.record_id !== id || !data.snapshot_token) throw new Error('INVALID_SNAPSHOT');
    snapshot = data;
    $('record').textContent = id + ' · 版本 ' + data.row_version;
    $('refresh').disabled = false;
    $('field').disabled = !!currentDraft?.followup;
    $('field').value = fieldId;
    for (const button of $('records').children)
      button.setAttribute('aria-pressed', String(button.dataset.id === id));
    const field = fieldFor(selectedTable, fieldId);
    showValue(field?.sensitive ? undefined : (prior?.after_value ?? keepValue));
    if (prior && prior.row_version !== data.row_version)
      notice('原记录已变化，请按新快照核对原值、拟更正值和证明材料。', true);
    else if (prior && field?.sensitive) notice('敏感字段已脱敏。请重新填写并核对拟更正值。');
    else notice();
    if (!prior) draftDirty = true;
  } catch (error) {
    if (signal.aborted) return;
    $('record').textContent = '未读取，请重新选择';
    notice(message(error), true);
  }
}
function extraEvidence() {
  const required = !!selectedField?.core || $('reason').value === 'OTHER';
  const input = $('extra').querySelector('input');
  input.required = required && !input.dataset.saved;
  $('extra-label').textContent = required ? '附加凭证（核心字段或其他原因必填）' : '附加凭证（选填）';
}
function showValue(value) {
  selectedField = fieldFor(selectedTable, $('field').value);
  const field = selectedField;
  const node = $('new-value');
  node.replaceChildren();
  $('before').textContent = '—';
  $('constraints').textContent = '';
  extraEvidence();
  if (!field || !snapshot) return;
  const before = snapshot.values[field.id];
  $('before').textContent = valueFor(field, before);
  const enumerated = !!field.enum_ref;
  const type = enumerated ? 'select' : field.data_type === 'date' ? 'date' : 'number';
  const spec = {
    ...field,
    id: 'after_value',
    label: '拟更正值',
    type,
    required: true,
    options: catalog.enums[field.enum_ref] || [],
  };
  const label = fieldControl(spec, value);
  const input = label.querySelector('input, select');
  input.id = 'after';
  if (type === 'number') input.step = field.data_type === 'integer' ? '1' : 'any';
  const constraints = [];
  if (field.sensitive) constraints.push('敏感字段已脱敏');
  if (field.data_type === 'integer') constraints.push('只接受整数');
  if (field.min != null) constraints.push('最小值 ' + field.min);
  if (field.max != null) constraints.push('最大值 ' + field.max);
  $('constraints').textContent = constraints.join(' · ');
  input.oninput = () => {
    const next = type === 'number' ? input.valueAsNumber : input.value;
    input.setCustomValidity(!field.sensitive && before === next ? errors.UNCHANGED_VALUE : '');
  };
  input.oninput();
  node.append(label);
}
async function edit(ticket) {
  await loadCatalog();
  currentDraft = ticket;
  draftDirty = false;
  draftTrace = ticket?.trace_id || traceId();
  const p = ticket?.payload;
  $('application').reset();
  $('form-title').textContent = ticket ? '编辑更正草稿' : '新建更正申请';
  $('save-guide').textContent =
    !ticket || threeStep(ticket)
      ? '保存草稿后，申请人核对并提交，数字工程室审核，总经理终审。'
      : '保存后，请在工单详情核对原值和拟更正值，再提交审核。';
  $('draft-id').textContent = ticket?.id || '';
  $('version').textContent = '目录版本 ' + catalog.version;
  populate($('domain'), domains(), '全部业务域', tableFor(p?.table)?.domain);
  populate($('reason'), catalog.reasons, '请选择原因', p?.reason);
  const marker = element('span', '');
  marker.id = 'extra-label';
  $('extra').replaceChildren(fieldControl({ id: 'file_hash', type: 'file', label: marker }, p?.file_hash));
  dynamicFields($('application-fields'), catalog.applicationFields, p?.inputs);
  selectedTable = null;
  matchTables(p?.table || '');
  for (const id of ['domain', 'table-query', 'table']) $(id).disabled = !!ticket?.followup;
  if (p && selectedTable && !ticket.followup) {
    $('record-query').value = p.record_id;
    scheduleSearch();
  }
  $('detail').close();
  $('ledger').hidden = true;
  $('editor').hidden = false;
  $('create').hidden = true;
  notice();
  window.scrollTo(0, 0);
  if (p && selectedTable) await readRecord(p.record_id, p);
  else if (p) notice('原业务表已不可用，请重新核对更正对象。', true);
}
function discardEditor() {
  cancelSearch();
  $('application').reset();
  clearRecord();
  $('editor').hidden = true;
  $('ledger').hidden = false;
  $('create').hidden = !catalog.can_create;
  draftDirty = false;
  currentDraft = null;
  window.scrollTo(0, 0);
}
async function save() {
  if (snapshot?.recheck) {
    notice('目录已更新，请重新读取并核对原值。', true);
    return;
  }
  if (!snapshot || !selectedField || !$('after')) {
    notice('请先选择业务记录，核对当前值并选择更正字段。', true);
    return;
  }
  const body = {
    table: selectedTable.id,
    field: selectedField.id,
    record_id: snapshot.record_id,
    snapshot_token: snapshot.snapshot_token,
    after_value: await inputValue($('after'), draftTrace),
    reason: $('reason').value,
    file_hash: await inputValue($('extra').querySelector('input'), draftTrace),
    inputs: await inputsFor($('application-fields'), draftTrace),
    version: currentDraft?.version,
  };
  const path = currentDraft ? ticketPath(currentDraft) + '/edit' : '/tickets';
  const result = await request(path, { body, trace: draftTrace });
  discardEditor();
  notice();
  renderDetail(result);
  notice('草稿已保存。请核对申请材料和更正内容，再提交审核。');
}
$('domain').onchange = () => matchTables();
$('table-query').oninput = () => matchTables();
$('table').onchange = () => selectTable($('table').value);
$('record-query').oninput = (event) => {
  if (!event.isComposing) scheduleSearch();
};
$('field').onchange = () => showValue();
$('refresh').onclick = () => readRecord(snapshot.record_id);
$('reason').onchange = extraEvidence;
$('application').oninput = () => {
  draftDirty = true;
};
$('application').onkeydown = (event) => {
  if (event.key === 'Enter' && event.target.type === 'search') event.preventDefault();
};
$('application').onsubmit = (event) => {
  event.preventDefault();
  run(save, true);
};
$('back').onclick = () => {
  if (draftDirty && !confirm('返回台账会放弃未保存的填写内容，是否继续？')) return;
  discardEditor();
  run(() => list(listPage));
};
$('create').onclick = () => run(() => edit());

function facts(entries) {
  const list = element('dl', '');
  for (const [label, value] of entries) {
    if (value == null || value === '') continue;
    const dd = element('dd', '');
    dd.append(value);
    list.append(element('dt', '', label), dd);
  }
  return list;
}
function attachment(t, hash) {
  if (!hash || !t.downloadable?.includes(hash)) return null;
  return button(
    '下载凭证 · ' + hash.slice(0, 10),
    () => run(() => download(ticketPath(t) + '/files/' + encodeURIComponent(hash), hash + '.bin')),
    'link'
  );
}
function itemsFrom(t, fields, inputs) {
  return (fields || []).map((f) => {
    const value = inputs?.[f.id];
    const text =
      f.type === 'file'
        ? attachment(t, value)
        : f.type === 'checkbox'
          ? value
            ? '已确认'
            : '未确认'
          : f.type === 'datetime-local'
            ? value?.replace('T', ' ')
            : optionLabel(f.options, value);
    return [f.label, text];
  });
}
function diff(field, before, after) {
  const group = element('div', 'diff');
  for (const [title, value] of [
    ['申请时原值', before],
    ['拟更正值', after],
  ]) {
    const box = element('div', '');
    box.append(element('small', '', title), element('strong', '', valueFor(field, value)));
    group.append(box);
  }
  return group;
}
function approvalStep(t, event) {
  if (!threeStep(t) || event.kind !== 'TRANSITION_EVENT') return;
  const { from_stage, action } = event.detail;
  return approvalSteps.find(
    (step) => step.stage === from_stage && (step.action === action || action === 'reject')
  );
}
function approvalProgress(t, events) {
  const list = $('approval');
  list.replaceChildren();
  list.hidden = !threeStep(t);
  if (list.hidden) return;
  // Only recorded decisions can mark a step as completed or rejected.
  for (const step of approvalSteps) {
    const entry = element('li', '', step.label);
    const event = events.find((e) => approvalStep(t, e) === step);
    let text = '未到达';
    if (event) {
      const rejected = event.detail.action === 'reject';
      entry.dataset.result = rejected ? 'rejected' : 'done';
      text = rejected ? '已驳回' : step.action === 'submit' ? '已提交' : '已通过';
      entry.title = event.operator_id + ' · ' + dateTime(event.at);
    } else if (t.stage === step.stage) {
      entry.setAttribute('aria-current', 'step');
      text = step.pending;
    }
    entry.append(element('small', '', text));
    list.append(entry);
  }
}
function timeline(t, events, field) {
  const list = element('ol', 'timeline');
  const kinds = {
    TICKET_SNAPSHOT: '提交快照',
    TRANSITION_EVENT: '办理记录',
    DATA_DIFF: '更正前后对比',
    EXECUTION_RECEIPT: '中台执行回执',
  };
  for (const event of events) {
    const { kind, at, operator_id, detail: d } = event;
    const li = element('li', '');
    const entry = element('details', '');
    const title = element('summary', '', d.comment || kinds[kind] || '审计记录');
    title.append(element('small', '', dateTime(at) + ' · ' + operator_id));
    entry.append(title);
    if (kind === 'TRANSITION_EVENT') {
      entry.append(
        facts([
          ['审批环节', approvalStep(t, event)?.label],
          ['操作部门', d.department],
          ['原状态', states[d.from_state]],
          ['新状态', states[d.to_state]],
          ['关联申请', d.child_id || d.parent_ticket_id],
          ...itemsFrom(t, d.fields, d.inputs),
        ])
      );
    } else if (kind === 'TICKET_SNAPSHOT') {
      entry.append(
        facts([
          ['提交人', caption(d.submitter)],
          ['客户端地址', d.client_ip],
          ['跟踪编号', d.trace_id],
          ['数据目录版本', d.payload.catalog_version],
          ['记录版本', d.payload.row_version],
          ...itemsFrom(t, catalog.applicationFields, d.payload.inputs),
          ['附加凭证', attachment(t, d.payload.file_hash)],
        ])
      );
    } else if (kind === 'DATA_DIFF') {
      entry.append(diff(field, d.before_snapshot[t.payload.field], d.after_snapshot[t.payload.field]));
    } else {
      const response = d.webhook || d.response;
      entry.append(
        facts([
          ['下发次数', d.attempt],
          ['处理方式', d.webhook ? '回调' : '中台请求'],
          ['响应状态码', d.http_status],
          ['耗时（毫秒）', d.duration_ms],
          ['执行结果', states[response?.status]],
          ['影响条数', response?.affected_rows],
          ['记录版本', response?.row_version],
          ['幂等编号', d.request?.body?.idempotency_key || response?.idempotency_key],
          [
            '异常',
            errors[d.error] ||
              (d.exception || response?.error ? '未取得有效执行回执，请核实处理进度。' : null),
          ],
        ])
      );
    }
    li.append(entry);
    list.append(li);
  }
  return list;
}
function renderDetail({ ticket: t, events, actions }) {
  const p = t.payload;
  const table = tableFor(p.table);
  const field = fieldFor(table, p.field);
  const panel = $('facts');
  $('detail-id').textContent = t.id;
  approvalProgress(t, events);
  const materials = element('details', '');
  materials.open = true;
  materials.append(
    element('summary', '', '申请材料'),
    facts([...itemsFrom(t, catalog.applicationFields, p.inputs), ['附加凭证', attachment(t, p.file_hash)]])
  );
  panel.replaceChildren(
    element('h3', '', [table?.name || p.table, p.record_id, field?.name || p.field].join(' / ')),
    diff(field, p.before_value, p.after_value),
    facts([
      ['申请人', caption(t.applicant)],
      ['管理线条', t.applicant.line],
      ['申请时间', dateTime(t.created_at)],
      ['原因分类', optionLabel(catalog.reasons, p.reason)],
      ['归口部门', t.owners?.join('、')],
      ['原申请编号', t.parent_ticket_id],
      ['关联新单', t.child_id],
      ['跟踪编号', t.trace_id],
    ]),
    materials,
    element('h3', '', '审计记录 · ' + events.length),
    timeline(t, events, field)
  );
  const handling = $('handling');
  const assessment =
    t.stage === 'GM' && threeStep(t)
      ? events.find((e) => e.kind === 'TRANSITION_EVENT' && e.detail.action === 'assess')?.detail
      : undefined;
  handling.replaceChildren(
    element('h3', '', '当前办理'),
    facts([
      ['工单状态', status(t.state)],
      ['办理环节', t.stage_label],
      ['技术评定风险', optionLabel(catalog.applicationFields.find((f) => f.id === 'risk')?.options, t.risk)],
      ['执行窗口起', t.window_start && dateTime(t.window_start)],
      ['执行窗口止', t.window_end && dateTime(t.window_end)],
      ...(threeStep(t)
        ? [
            ['审核人', t.assessor_id],
            ['终审人', t.authorizer_id],
          ]
        : [['执行人', t.operator_id]]),
      ['审核意见及依据', attachment(t, assessment?.inputs?.evidence)],
      ['影响条数', t.receipt?.affected_rows],
      ['已会签部门', threeStep(t) ? null : t.signatures?.map((s) => s.department).join('、')],
      ['评价档位', t.rating],
      ['最后更新', dateTime(t.updated_at)],
    ])
  );
  if (threeStep(t) && t.state === 'APPROVED_QUEUED') {
    handling.append(element('p', 'hint', '总经理已批准。系统将在执行窗口内自动向数据中台下发更正指令。'));
  }
  if (t.dead_letter) handling.append(element('p', 'hint', '已转入异常队列，等待核实中台执行结果。'));
  if (t.reconciliation_issue)
    handling.append(element('p', 'hint', '中台回执存在疑点，请按追踪编号核对，勿重复下发。'));
  if (t.state === 'COMPLETED' && t.stage !== 'CLOSED') {
    const guidance = {
      VERIFY: '请申请部门核对更正结果和上下游影响。',
      ACCEPT: '业务验证已通过，等待申请部门复核。',
      REASSESS: '验证发现异常，等待信息化专员重新评估。',
      FOLLOWUP: '关联申请验证并关闭后，原单仍须重新验证。',
      RECTIFY: '请申请部门提交整改闭环报告。',
      RECHECK: '整改报告已提交，等待各方复查。',
      GM_CLOSE: '整改复查已通过，等待总经理确认关闭。',
    };
    handling.append(
      element(
        'p',
        'hint',
        '中台已执行更正，工单尚未关闭。' + (guidance[t.stage] || '请按当前办理环节继续处理。')
      )
    );
  }
  if (t.verification_due && (t.verification_overdue || t.stage === 'VERIFY')) {
    handling.append(
      element(
        'p',
        '',
        t.verification_overdue ? '业务验证已超过执行当日。' : '二级风险需在执行当日完成业务验证。'
      )
    );
  }
  if (t.can_edit) {
    const box = element('div', '');
    box.append(button('编辑草稿', () => run(() => edit(t))));
    if (!t.refresh_required)
      box.append(button('提交审核', () => run(() => operate(t, 'submit'), true), 'primary'));
    else handling.append(element('p', 'hint', '请先编辑草稿，重新读取记录并核对原值和范围。'));
    handling.append(box);
  }
  if (t.can_clone) {
    handling.append(
      element('p', '', '新申请保留与原单的关联。请重新核对记录、拟更正值和申请材料。'),
      button('复制为新申请', () => run(() => operate(t, 'clone'), true), 'primary')
    );
  }
  if (actions.length) handling.append(decisionForm(t, actions));
  else if (!t.can_edit && !t.can_clone) handling.append(element('p', '', '当前环节没有您可办理的操作。'));
  panel.scrollTop = handling.scrollTop = 0;
  decisionDirty = false;
  $('detail-message').hidden = true;
  if (!$('detail').open) $('detail').showModal();
  $('reload-detail').onclick = () => {
    if (discardDecision()) run(() => viewTicket(t));
  };
}
function decisionForm(t, actions) {
  const form = element('form', 'ui-form');
  const reviewing = threeStep(t) && t.state === 'PENDING_REVIEW';
  const label = element('label', '', reviewing ? '审批意见' : '办理意见');
  const select = element('select', 'ui-input');
  select.required = true;
  populate(
    select,
    actions.map((a) => ({ value: a.id, label: a.label })),
    reviewing ? '请选择审批意见' : '请选择办理操作'
  );
  label.append(select);
  const fields = element('div', 'dynamic');
  const submit = element('button', 'ui-button primary', '提交意见');
  submit.disabled = true;
  let chosen;
  select.onchange = () => {
    if (decisionDirty && !discardDecision()) {
      select.value = chosen?.id || '';
      return;
    }
    chosen = actions.find((a) => a.id === select.value);
    decisionDirty = false;
    dynamicFields(fields, chosen?.fields || []);
    submit.disabled = !chosen;
    submit.textContent = chosen?.label || '提交意见';
  };
  fields.oninput = () => {
    decisionDirty = true;
  };
  form.append(label, fields, submit);
  form.onsubmit = (event) => {
    event.preventDefault();
    if (chosen)
      run(
        async () => operate(t, 'decide', { action: chosen.id, inputs: await inputsFor(fields, t.trace_id) }),
        true
      );
  };
  return form;
}
async function operate(t, operation, params = {}) {
  const result = await request(ticketPath(t) + '/' + operation, {
    body: { version: t.version, ...params },
    trace: operation === 'clone' ? traceId() : t.trace_id,
  });
  renderDetail(result);
  notice(operation === 'clone' ? '已生成关联草稿，请编辑并核对后再提交。' : '已记录办理结果。');
}
async function viewTicket(t) {
  renderDetail(await request(ticketPath(t), { trace: t.trace_id }));
}
function discardDecision() {
  return !decisionDirty || confirm('此操作会放弃未提交的办理意见和凭证，是否继续？');
}
$('detail').oncancel = (event) => {
  event.preventDefault();
  $('close').click();
};
$('close').onclick = () => {
  if (busy || !discardDecision()) return;
  decisionDirty = false;
  $('detail').close();
  run(() => list(listPage));
};
window.addEventListener('beforeunload', (event) => {
  if (draftDirty || decisionDirty) {
    event.preventDefault();
    event.returnValue = true;
  }
});

async function start() {
  const panel = $('loading');
  const caption = panel.querySelector('span');
  $('retry').disabled = true;
  try {
    await loadCatalog(true);
    panel.hidden = true;
    $('ledger').hidden = false;
    catalogTimer = setTimeout(watchCatalog, Math.max(1000, catalog.ttl_ms));
    run(() => list());
  } catch (error) {
    if (session.signal.aborted) return;
    panel.dataset.state = 'error';
    caption.textContent = message(error);
    $('retry').hidden = false;
    $('retry').disabled = false;
  }
}
$('retry').onclick = start;
start();
