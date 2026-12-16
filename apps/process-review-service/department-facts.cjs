// Governance-Knowledge 316c27a, validate-department-facts.cjs (pure validator, CLI omitted).
const options = require('./config/department-options.json');
const version = 'department-facts-draft-1';
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = (value) => typeof value === 'string' && value.trim() !== '';
const identifier = /^[A-Za-z][A-Za-z0-9_-]*$/;

// A single element array describes a list, a trailing ? an optional key.
// References are scoped to this file. Business IDs need not encode a type.
const processShape = {
  id: 'text',
  name: 'text',
  purpose: 'fact',
  scope: 'fact',
  trigger: 'fact',
  entry: 'steps',
  result: 'fact',
  terms: ['text'],
  sources: ['sources'],
};
const shapes = {
  related_processes: { name: 'text', scope: 'fact' },
  sources: { kind: 'original|statement|summary|unavailable', locator: 'text' },
  clauses: { title: 'text', text: 'fact', scope: 'fact', condition: 'fact', exceptions: 'fact' },
  steps: {
    actor: 'fact',
    action: 'fact',
    input: 'fact',
    output: 'fact',
    completion: 'fact',
    clauses: ['clauses'],
    'systems?': ['systems'],
    'timing?': 'fact',
  },
  transitions: {
    from: 'steps',
    condition: 'fact',
    'to?': 'steps',
    'end?': 'text',
    'pending?': 'pending',
    'clauses?': ['clauses'],
  },
  objects: { name: 'text', grain: 'fact' },
  fields: {
    name: 'text',
    object: 'objects',
    level: 'enterprise|department|process|candidate',
    meaning: 'fact',
    origin: 'fact',
    domain: 'fact',
    change: 'fact',
    destination: 'fact',
    methods: ['manual|reference|computed|enum|status|generated|transfer|note'],
    'catalog?': 'fact',
    'distribution?': 'fact',
    'formula?': 'fact',
    'rounding?': 'fact',
    'inputs?': ['fields'],
    'transfer?': 'fact',
    'from_system?': 'systems',
    'to_system?': 'systems',
    'clauses?': ['clauses'],
  },
  forms: { name: 'text', 'system?': 'systems' },
  uses: {
    form: 'forms',
    section: 'text',
    label: 'text',
    field: 'fields',
    steps: ['steps'],
    mode: 'manual|copy|reference|computed|generated|select|display',
    entry: 'fact',
    'from_use?': 'uses',
    'difference?': 'fact',
    'clauses?': ['clauses'],
  },
  systems: { name: 'text', role: 'fact' },
  issues: {
    targets: ['target'],
    problems: ['problems'],
    wishes: ['wishes'],
    'description?': 'text',
    'proposal?': 'text',
    'constraints?': 'fact',
    'existing_solution?': 'fact',
  },
  pending: {
    kind: 'unknown|conflict|proposal',
    targets: ['target'],
    impact: 'text',
    ask: 'text',
    question: 'text',
  },
};
const groups = Object.keys(shapes);
const targetGroups = new Set([
  'process',
  ...groups.filter((g) => !['pending', 'issues', 'sources'].includes(g)),
]);

function validateFacts(doc) {
  const errors = [],
    review = [];
  const fail = (path, code, message) => errors.push({ path, code, message });
  const ask = (path, code, message) => review.push({ path, code, message });
  const result = () => ({ valid: !errors.length, errors, review, business_review: 'not_assessed' });
  if (!isRecord(doc) || doc.schema_version !== version || doc.dictionary_version !== options.version) {
    fail('/', 'VERSION', '请核对部门模板和选项表版本，旧流程稿请用原工具检查。');
    return result();
  }
  const root = ['schema_version', 'dictionary_version', 'revision', 'process', ...groups];
  for (const key of Object.keys(doc)) if (!root.includes(key)) fail('/' + key, 'EXTRA', '模板没有这一项。');
  if (!isText(doc.revision)) fail('/revision', 'REQUIRED', '请标明稿件版次。');
  const types = new Map();
  function register(id, group, path) {
    if (!isText(id) || !identifier.test(id))
      fail(path, 'ID', '编号以英文字母开头，可用字母、数字、短横线和下划线。');
    else if (types.has(id)) fail(path, 'DUPLICATE', '这个编号已被其他记录使用。');
    else types.set(id, group);
  }
  if (!isRecord(doc.process)) fail('/process', 'SHAPE', '缺少流程基本信息。');
  else register(doc.process.id, 'process', '/process/id');
  for (const group of groups) {
    if (!isRecord(doc[group])) {
      fail('/' + group, 'SHAPE', '请保留模板中的这一组，暂无记录时用空对象。');
      continue;
    }
    for (const [id, row] of Object.entries(doc[group])) {
      const path = '/' + group + '/' + id;
      register(id, group, path);
      if (!isRecord(row)) fail(path, 'SHAPE', '每条记录应为对象。');
    }
  }
  if (errors.length) return result();
  if (!Object.keys(doc.steps).length) fail('/steps', 'EMPTY', '请说明实际办理步骤。');
  const unknowns = [];
  function item(value, type, path) {
    if (value === null && type === 'fact') {
      unknowns.push(path);
    } else if (!isText(value)) {
      fail(path, 'REQUIRED', '缺少内容或类型有误。未知事实可用 null 并关联待核实项。');
    } else if (
      type === 'target'
        ? !targetGroups.has(types.get(value))
        : groups.includes(type) && types.get(value) !== type
    ) {
      fail(path, 'REFERENCE', '引用不存在或指向了另一类记录。');
    } else if (type.includes('|') && !type.split('|').includes(value)) {
      fail(path, 'ENUM', '取值不在该项允许范围内。');
    } else if (['problems', 'wishes'].includes(type) && !Object.hasOwn(options[type], value)) {
      fail(path, 'OPTION', '请使用本列选项编码，不能使用选择序号。');
    }
  }
  function rowCheck(row, shape, path) {
    const keys = new Set(Object.keys(shape).map((k) => k.replace(/\?$/, '')));
    for (const k of Object.keys(row)) if (!keys.has(k)) fail(path + '/' + k, 'EXTRA', '模板没有这一项。');
    for (const [spec, type] of Object.entries(shape)) {
      const key = spec.replace(/\?$/, '');
      if (spec.endsWith('?') && !Object.hasOwn(row, key)) continue;
      const value = row[key],
        at = path + '/' + key;
      if (!Array.isArray(type)) {
        item(value, type, at);
        continue;
      }
      if (!Array.isArray(value)) {
        fail(at, 'LIST', '此处应为列表。');
        continue;
      }
      if (new Set(value).size !== value.length) fail(at, 'DUPLICATE', '同一项只列一次。');
      if (!value.length && ['targets', 'steps', 'methods', 'inputs'].includes(key))
        fail(at, 'EMPTY', '至少列出一项。');
      if (!value.length && ['problems', 'wishes', 'sources'].includes(key))
        ask(at, 'BLANK', '尚未回答或尚未取得依据。');
      value.forEach((v, i) => item(v, type[0], at + '/' + i));
      if (
        ['problems', 'wishes'].includes(key) &&
        value.length > 1 &&
        value.some((v) => isText(v) && options[key][v]?.exclusive)
      )
        fail(at, 'EXCLUSIVE', '没有或未核实只能在本列单选。');
    }
  }
  rowCheck(doc.process, processShape, '/process');
  for (const group of groups) {
    const shape = group === 'sources' ? shapes[group] : { ...shapes[group], sources: ['sources'] };
    for (const [id, row] of Object.entries(doc[group])) rowCheck(row, shape, '/' + group + '/' + id);
  }
  if (errors.length) return result();

  const open = new Set();
  for (const [id, p] of Object.entries(doc.pending)) {
    const path = '/pending/' + id;
    p.targets.forEach((t) => open.add(t));
    ask(path, p.kind, p.question);
    if (p.kind === 'conflict' && p.targets.length < 2 && p.sources.length < 2)
      ask(path, 'COMPARE', '请指出冲突双方的原文或办理位置。');
  }
  function gap(id, path, message) {
    if (!open.has(id)) ask(path, 'FOLLOW_UP', message + ' 请补充依据或登记待核实项。');
  }
  for (const path of unknowns) ask(path, 'UNKNOWN', '这项事实仍不清楚，请核对待核实项是否覆盖。');
  for (const [id, source] of Object.entries(doc.sources)) {
    if (['unavailable', 'summary'].includes(source.kind))
      ask('/sources/' + id, 'SOURCE', '核对原件可用范围。');
  }
  for (const [id, issue] of Object.entries(doc.issues)) {
    for (const key of ['problems', 'wishes']) {
      if (issue[key].includes('UNKNOWN')) ask('/issues/' + id + '/' + key, 'UNKNOWN', '已明确标为尚未核实。');
    }
  }
  if (!Object.keys(doc.issues).length) ask('/issues', 'BLANK', '没有记录，不能推定没有问题或诉求。');

  const next = new Map(Object.keys(doc.steps).map((id) => [id, []]));
  for (const [id, t] of Object.entries(doc.transitions)) {
    const path = '/transitions/' + id;
    if (['to', 'end', 'pending'].filter((k) => Object.hasOwn(t, k)).length !== 1)
      fail(path, 'DESTINATION', '每种条件只填一个去向，下一步、结束结果或待核实编号。');
    if (t.pending && !doc.pending[t.pending].targets.some((x) => x === id || x === t.from))
      fail(path, 'UNRELATED', '这个待核实项没有指向本次交接或出发步骤。');
    next.get(t.from).push(t);
  }
  // Traverse definitions once. Returning to the same step is a legitimate business event.
  const reachable = new Set([doc.process.entry]);
  let hasExit = false;
  for (const id of reachable) {
    for (const t of next.get(id)) {
      if (t.to) reachable.add(t.to);
      if (t.end) hasExit = true;
    }
  }
  if (!hasExit) ask('/transitions', 'NO_END', '从入口还找不到已知结束结果。');
  for (const [id, routes] of next) {
    if (!reachable.has(id)) ask('/steps/' + id, 'UNREACHABLE', '从当前入口走不到这一步。');
    if (!routes.length) ask('/steps/' + id, 'NO_ROUTE', '完成后交给谁、如何结束或还有什么待问？');
  }

  const independent = new Map();
  const labels = new Map(Object.keys(doc.fields).map((k) => [k, new Set()]));
  for (const [id, use] of Object.entries(doc.uses)) {
    const path = '/uses/' + id;
    labels.get(use.field).add(use.label);
    // A matching label is not evidence that two independently filled values are identical.
    if (!use.from_use && use.mode === 'manual') {
      const key = JSON.stringify([use.field, use.label.trim()]);
      if (independent.has(key) && !use.difference)
        ask(
          path + '/field',
          'CHECK_MEANING',
          '与 ' + independent.get(key) + ' 同名且分别手填，请核对两处记录的是否为同一个事实。'
        );
      else independent.set(key, id);
    }
    if (use.from_use) {
      if (use.from_use === id || doc.uses[use.from_use].field !== use.field)
        fail(
          path + '/from_use',
          'REUSE',
          '原值沿用须指向另一处使用同一定义的字段。转换后含义不同应另作定义。'
        );
    } else if (use.mode === 'copy' || use.mode === 'reference') {
      gap(id, path, '请核实带入或抄写的原值位置。');
    }
  }
  const checked = new Set();
  for (const id of Object.keys(doc.uses)) {
    const chain = new Set();
    let current = id;
    while (current && !checked.has(current)) {
      if (chain.has(current)) {
        fail('/uses/' + current + '/from_use', 'CYCLE', '抄写来源绕回自己，请找到最初提供原值的栏位。');
        break;
      }
      chain.add(current);
      current = doc.uses[current].from_use;
    }
    for (const seen of chain) checked.add(seen);
  }
  for (const [id, f] of Object.entries(doc.fields)) {
    const path = '/fields/' + id;
    if (f.meaning !== null) {
      const normalize = (text) => text.replace(/[\s，。、“”「」]/g, '');
      const meaning = normalize(f.meaning);
      if (
        [f.name, ...labels.get(id)].some((name) => {
          const label = normalize(name);
          return (
            meaning === label ||
            (meaning.startsWith(label) && meaning.endsWith(label) && /就是|指的是|即为|是指/.test(meaning))
          );
        })
      )
        fail(path + '/meaning', 'CIRCULAR', '只重复了字段名。请说明它记录哪一次业务的什么事实。');
    }
    const required = [];
    if (f.methods.includes('computed')) required.push('inputs', 'formula', 'rounding');
    if (f.methods.includes('transfer')) required.push('from_system', 'to_system', 'transfer');
    if (f.level === 'enterprise') required.push('catalog', 'distribution');
    if (f.level === 'candidate') gap(id, path, '公共定义仍需确认。');
    for (const key of required)
      if (!Object.hasOwn(f, key)) ask(path + '/' + key, 'FOLLOW_UP', '请核实此类字段的必要说明。');
    if (f.inputs?.includes(id)) fail(path + '/inputs', 'SELF', '请区分本次计算结果和原始输入。');
  }
  return result();
}

module.exports = { validateFacts, version };
