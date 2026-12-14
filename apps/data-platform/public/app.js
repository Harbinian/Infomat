import { element, feedback } from './foundation/ui.js';

const $ = (id) => document.getElementById(id);
const count = (n) => (n == null ? '—' : new Intl.NumberFormat('zh-CN').format(n));
const layers = {
  object: '地图对象',
  attribute: '对象字段',
  physical: '物理字段',
  offline: '线下表单字段',
  json: 'JSON 字段',
};
const statuses = { direct: '结构有据', candidate: '待核实', mapped: '原图关系' };
const natures = {
  object_flow: '对象关系',
  correspondence: '对应关系',
  structural_projection: '结构投影',
  validation_reference: '校验引用',
  value_flow: '取值关系',
  unspecified: '性质未明',
};
const sides = { upstream: '直接上游', downstream: '直接下游', related: '关联' };
const usage = {
  all_empty: '全空列',
  has_values: '存在有值记录',
  unknown: '使用情况未知',
  json_unconfirmed: 'JSON 字段使用情况待核实',
  offline_unconfirmed: '线下字段使用情况待核实',
};
const kinds = {
  json_form_reference: '表单项字段引用',
  json_source_declaration: '字段来源声明',
  derived_template_correspondence: '模板派生位置',
  offline_json_candidate: '线下与流程字段对应候选',
  json_system_candidate: '流程与物理列对应候选',
  json_physical_mention: '物理列名提及',
  view_projection: '视图列投影',
  legacy_lineage_candidate: '历史字段定位候选',
};
const requests = new Map();
const trail = [];
let summary,
  selected,
  searchTimer,
  composing = false,
  selectionRevision = 0;
let activeLayer = 'object';
const trace = { direction: 'downstream', depth: 3, candidates: false };

// All catalog text, including evidence and sample values, is displayed as text.
function el(tag, className = '', ...children) {
  const node = element(tag, className);
  node.append(...children.filter((value) => value != null && value !== false));
  return node;
}
function button(label, action, className = 'plain') {
  const node = element('button', 'ui-button');
  if (className) node.classList.add(...className.split(' '));
  node.append(label);
  node.type = 'button';
  node.addEventListener('click', action);
  return node;
}
function labeled(tag, text, className = '') {
  const node = el(tag, className, text);
  node.title = text;
  return node;
}
function option(value, label) {
  const node = el('option', '', label);
  node.value = value;
  return node;
}
function message(text, retry) {
  const body = feedback(text, Boolean(retry));
  body.classList.add('message');
  if (retry) body.append(button('重新加载', retry, ''));
  return body;
}
function table(headers, rows, className = '') {
  const head = el('tr', '', ...headers.map((label) => el('th', '', label)));
  const body = el('tbody');
  for (const cells of rows) body.append(el('tr', '', ...cells.map((value) => el('td', '', value ?? '—'))));
  const table = element('table', 'ui-list data-table');
  if (className) table.classList.add(className);
  table.append(el('thead', '', head), body);
  return table;
}
function label(node) {
  return node.label || node.name || node.id;
}
function locationOf(node) {
  const name = [node.table, node.table !== node.name && node.name].filter(Boolean).join('.');
  return [node.system, name].filter(Boolean).join(' · ') || node.id;
}
function sourceName(id) {
  return summary.sources.find((item) => item.id === id)?.label || id || '来源未标明';
}
function badge(status) {
  return el('span', 'tag ' + status, statuses[status] || status || '待核实');
}
function layerTag(node) {
  return el('span', 'tag ' + node.layer, layers[node.layer] || node.layer);
}
function nodeLink(node) {
  const link = button(labeled('strong', label(node)), () => follow(node.id), 'plain node-link');
  link.append(el('code', '', locationOf(node)));
  link.title = '追溯 ' + label(node) + ' · ' + locationOf(node);
  return link;
}
function fieldLink(id, labels, node) {
  const title = labels?.[id];
  const text = typeof title === 'string' && title.trim() ? title : node ? locationOf(node) : id;
  const link = button(text, () => follow(id), 'plain id-link');
  link.title = id;
  return link;
}
function fieldLinks(ids, labels) {
  if (!ids?.length) return '未提供字段来源';
  return el('div', '', ...ids.map((id) => el('div', '', fieldLink(id, labels))));
}
function cancel(...slots) {
  for (const key of slots) {
    const pending = requests.get(key);
    pending?.controller.abort();
    pending?.target.removeAttribute('aria-busy');
    requests.delete(key);
  }
}
// One active request per visible panel. Both request identity and edition must still match.
async function request(slot, path, params, target, render, retry) {
  cancel(slot);
  const pending = { controller: new AbortController(), target };
  requests.set(slot, pending);
  const version = summary?.version;
  const query = new URLSearchParams(params);
  if (version) query.set('version', version);
  target.replaceChildren(message('正在加载…'));
  target.setAttribute('aria-busy', 'true');
  try {
    const response = await fetch(path + (query.size ? '?' + query : ''), {
      signal: AbortSignal.any([pending.controller.signal, AbortSignal.timeout(20000)]),
      cache: 'no-store',
    });
    const data = await response.json();
    if (requests.get(slot) !== pending) return;
    if (response.status === 409 || (response.ok && version && version !== data.version)) {
      target.replaceChildren(message('版本已变化，请刷新目录后重新查询。', refresh));
    } else if (!response.ok) {
      target.replaceChildren(message(data.error || '暂时无法读取，请重试。', retry));
    } else {
      render(data);
    }
  } catch {
    if (requests.get(slot) === pending)
      target.replaceChildren(message('加载失败，请检查连接或重试。', retry));
  } finally {
    if (requests.get(slot) === pending) {
      target.removeAttribute('aria-busy');
      requests.delete(slot);
    }
  }
}
function setLayer(value) {
  activeLayer = value;
  $('search').placeholder = value ? '在' + layers[value] + '中搜索' : '搜索对象、表名或字段';
  for (const item of $('layers').children)
    item.setAttribute('aria-pressed', String(item.dataset.layer === value));
}
function refresh() {
  clearTimeout(searchTimer);
  cancel(...requests.keys());
  $('inspector').close();
  summary = null;
  $('workspace').hidden = true;
  $('sources').disabled = $('products').disabled = $('services').disabled = true;
  $('version').textContent = '—';
  $('version').removeAttribute('title');
  $('layers').replaceChildren();
  $('totals').replaceChildren();
  $('boot').hidden = false;
  request(
    'summary',
    '/api/summary',
    {},
    $('boot'),
    (data) => {
      const totals = data.totals;
      const order = Object.keys(layers);
      const metrics = [
        { layer: '', count: totals.nodes },
        ...data.layers.slice().sort((a, b) => order.indexOf(a.layer) - order.indexOf(b.layer)),
      ];
      for (const { layer, count: n } of metrics) {
        const item = button(
          layers[layer] || layer || '全部资产',
          () => {
            setLayer(layer);
            loadList();
          },
          'metric'
        );
        item.dataset.layer = layer;
        item.append(el('strong', '', count(n)));
        item.title = '版本内总数，包含已排除项。点击筛选资产目录。';
        $('layers').append(item);
      }
      setLayer(metrics.some((m) => m.layer === activeLayer) ? activeLayer : '');
      const previous = $('system').value;
      $('system').replaceChildren(
        option('', '全部来源系统'),
        ...data.systems.map((item) => option(item.system, item.system + ' · ' + count(item.count)))
      );
      if (data.systems.some((s) => s.system === previous)) $('system').value = previous;
      $('version').textContent = $('version').title = data.version;
      $('totals').textContent =
        '关系 ' +
        count(totals.edges) +
        '　·　待核实项 ' +
        count(totals.gaps) +
        (data.scope
          ? '　·　全空列 ' +
            count(data.scope.allEmpty) +
            '　·　历史字段关系 ' +
            count(data.scope.legacyRelations)
          : '');
      $('sources').disabled = $('services').disabled = false;
      $('products').disabled = !data.products?.length;
      $('workspace').hidden = false;
      summary = data;
      loadList();
      $('boot').hidden = true;
    },
    refresh
  );
}

function resetSelection() {
  cancel('list', 'asset', 'trace');
  trail.length = 0;
  selected = null;
  $('asset-count').textContent = $('range').textContent = '';
  $('previous').disabled = $('next').disabled = true;
  $('detail').replaceChildren(message('选择左侧资产查看血缘和证据。'));
}
function loadList(offset = 0) {
  clearTimeout(searchTimer);
  searchTimer = null;
  if (!summary) return;
  resetSelection();
  const revision = ++selectionRevision;
  const params = {
    q: $('search').value.trim(),
    layer: activeLayer,
    system: $('system').value,
    offset,
    limit: 30,
    includeExcluded: Number($('excluded').checked),
  };
  request(
    'list',
    '/api/assets',
    params,
    $('list'),
    (data) => {
      $('asset-count').textContent = count(data.total);
      $('range').textContent = data.total
        ? count(data.offset + 1) + '–' + count(data.offset + data.items.length) + ' / ' + count(data.total)
        : '0 项';
      $('previous').disabled = !data.offset;
      $('next').disabled = data.offset + data.items.length >= data.total;
      $('previous').onclick = () => loadList(Math.max(0, data.offset - data.limit));
      $('next').onclick = () => loadList(data.offset + data.limit);
      const nodes = data.items.map((node) => {
        const row = el('span', 'row', labeled('strong', label(node)), layerTag(node));
        if (node.excluded)
          row.append(el('span', 'tag exclusion', node.usage === 'all_empty' ? '全空列' : '已排除'));
        const item = button(
          row,
          () => {
            trail.length = 0;
            loadAsset(node.id);
          },
          'asset'
        );
        item.dataset.id = node.id;
        item.append(labeled('code', locationOf(node)));
        return item;
      });
      $('list').replaceChildren(...nodes);
      $('list').scrollTop = 0;
      if (!data.items.length) $('list').append(message('没有匹配项，请调整搜索词或重置筛选。'));
      else if (revision === selectionRevision) loadAsset(data.items[0].id);
    },
    () => loadList(offset)
  );
}
function follow(id) {
  if ($('inspector').open) $('inspector').close();
  // A product link can be followed while the search list is still loading.
  if (searchTimer) loadList();
  selectionRevision++;
  if (selected && id !== selected.id) trail.push(selected);
  loadAsset(id, true);
}
function loadAsset(id, refocus = false) {
  cancel('trace');
  for (const item of $('list').children) {
    if (item.dataset.id === id) item.setAttribute('aria-current', 'true');
    else item.removeAttribute('aria-current');
  }
  request(
    'asset',
    '/api/asset',
    { id },
    $('detail'),
    (data) => {
      selected = data.node;
      showAsset(data);
      if (refocus) $('asset-title').focus();
    },
    () => loadAsset(id, refocus)
  );
}
function showAsset(data) {
  const { node, parent, source, relations, children, gaps } = data;
  const trailRow = el('nav', 'ui-breadcrumb trail', layerTag(node), node.system);
  trailRow.setAttribute('aria-label', '当前位置');
  if (node.excluded)
    trailRow.append(el('span', 'tag exclusion', node.usage === 'all_empty' ? '全空列 · 已排除' : '已排除'));
  else if (node.usage) trailRow.append(el('span', 'tag', usage[node.usage] || node.usage));
  if (parent) trailRow.append(button('所属对象 · ' + label(parent), () => follow(parent.id)));
  if (trail.length) {
    const back = button('← 返回 ' + label(trail.at(-1)), () => loadAsset(trail.pop().id, true));
    trailRow.prepend(back);
  }
  const title = labeled('h2', label(node));
  title.id = 'asset-title';
  title.tabIndex = -1;
  const identity = el('div', 'row', title, node.dataType && el('span', 'tag', node.dataType));
  const meta = el(
    'div',
    'meta',
    labeled('span', locationOf(node)),
    labeled('span', '来源 · ' + (source?.label || sourceName(node.sourceId)))
  );
  if (node.locator) meta.append(labeled('span', node.locator));
  const tabs = element('nav', 'ui-nav tabs');
  tabs.setAttribute('aria-label', '资产详情视图');
  const content = el('div', 'scroller');
  content.id = 'content';
  $('detail').replaceChildren(el('div', 'asset-intro', trailRow, identity, meta), tabs, content);
  function tab(text, action) {
    const item = button(
      text,
      () => {
        cancel('trace');
        content.scrollTop = 0;
        for (const other of tabs.children) other.setAttribute('aria-pressed', String(other === item));
        action();
      },
      ''
    );
    tabs.append(item);
  }
  tab('直接关系 · ' + count(relations.length), () => showRelations(data));
  tab('影响分析', () => showTrace(data));
  if (node.layer === 'object' || children.length) {
    tab('所含字段 · ' + count(children.length), () => {
      content.replaceChildren(
        children.length
          ? table(
              ['字段', '类型', '来源'],
              children.map((child) => [
                nodeLink(child),
                child.dataType || layers[child.layer],
                sourceName(child.sourceId),
              ])
            )
          : message('该对象未提供字段清单。')
      );
    });
  }
  tab('待核实项 · ' + count(gaps.length), () => {
    content.replaceChildren(
      gaps.length
        ? table(
            ['待核实原因', '来源'],
            gaps.map((gap) => [gap.reason, sourceName(gap.sourceId)])
          )
        : message('当前版本没有列出该资产的待核实项。')
    );
  });
  tab('资产信息', () => {
    const rows = [
      ['资产标识', node.id],
      ['名称', node.name],
      ['显示名称', node.label],
      ['来源系统', node.system],
      ['表或对象', node.table],
      ['数据类型', node.dataType],
      ['使用标记', node.usage && (usage[node.usage] || node.usage)],
      ['目录范围', node.excluded ? '默认排除' : '默认展示'],
      ['来源', source?.label],
      ['位置', node.locator],
      ['来源摘要', source?.digest],
    ];
    content.replaceChildren(
      table(
        ['属性', '原始信息'],
        rows.filter((row) => row[1] != null)
      )
    );
  });
  tabs.firstChild.click();
}

function evidence(edge) {
  return el(
    'div',
    '',
    edge.evidence || '未提供附加证据',
    el('span', 'detail-text', sourceName(edge.sourceId))
  );
}
function kind(edge) {
  const nature = natures[edge.nature] || edge.nature || '性质未明';
  const label = kinds[edge.kind] || edge.kind;
  const cell = el('div', '', nature, label && label !== nature && el('span', 'detail-text', label));
  cell.title = [edge.kind, edge.nature, edge.direction].filter(Boolean).join(' · ');
  return cell;
}
function showRelations({ node, relations }) {
  const map = el('div', 'map');
  const tools = el('div', 'ui-toolbar tools');
  const body = el('div');
  const filters = new Map();
  function filter(side) {
    for (const [key, btn] of filters) btn.setAttribute('aria-pressed', String(side === key));
    const visible = relations.filter((link) => !side || side === link.side);
    body.replaceChildren(
      visible.length
        ? table(
            ['相对方向', '关联资产', '关系性质', '状态', '证据与来源'],
            visible.map(({ edge, peer, side }) => [
              sides[side],
              nodeLink(peer),
              kind(edge),
              el(
                'div',
                '',
                badge(edge.status),
                (node.excluded || peer.excluded) && el('div', 'pending', '历史关系 · 仅追溯')
              ),
              evidence(edge),
            ]),
            'relations'
          )
        : message('当前版本未记录直接关系，不能据此判断实际系统没有关联。')
    );
  }
  function sideButton(side) {
    const links = relations.filter((r) => r.side === side);
    const btn = button(sides[side], () => filter(side), '');
    btn.append(el('strong', '', count(links.length)));
    if (links.length) btn.append(labeled('small', label(links[0].peer) + (links.length > 1 ? ' 等' : '')));
    btn.disabled = !links.length;
    filters.set(side, btn);
    return btn;
  }
  const up = sideButton('upstream');
  const down = sideButton('downstream');
  map.append(
    up,
    el('span', up.disabled ? 'arrow empty' : 'arrow'),
    el('div', 'origin', el('small', '', '当前资产'), labeled('strong', label(node))),
    el('span', down.disabled ? 'arrow empty' : 'arrow'),
    down
  );
  const all = button('全部关系', () => filter(''), '');
  filters.set('', all);
  const related = relations.filter((r) => r.side === 'related').length;
  const other = button('关联 · ' + count(related), () => filter('related'), '');
  other.disabled = !related;
  filters.set('related', other);
  const help =
    up.disabled && down.disabled
      ? related
        ? '本项只有关联记录。点击资产名称继续追溯，关联不代表传值。'
        : '可切换至待核实项或资产信息查看详情。'
      : '选择上游或下游筛选关系，点击资产名称继续追溯。';
  tools.append(all, other, el('span', '', help));
  $('content').replaceChildren(map, tools, body);
  filter('');
}

function showTrace({ node, products }) {
  const direction = el(
    'select',
    'ui-input',
    option('downstream', '下游影响'),
    option('upstream', '上游追溯')
  );
  direction.value = trace.direction;
  const depth = el(
    'select',
    'ui-input',
    ...Array.from({ length: 8 }, (_, i) => option(i + 1, '最多 ' + (i + 1) + ' 层'))
  );
  depth.value = trace.depth;
  const candidates = element('input', 'ui-input');
  candidates.type = 'checkbox';
  candidates.checked = trace.candidates;
  const tools = el(
    'div',
    'ui-toolbar tools',
    el('label', '', '方向', direction),
    el('label', '', '深度', depth),
    el('label', '', candidates, '包含待核实关系')
  );
  const result = el('div');
  const description = el(
    'p',
    'hint',
    '仅沿有方向的取值、结构投影或概念流向逐层查找。结果表示潜在影响，不代表已发生业务传值。'
  );
  $('content').replaceChildren(tools, description);
  if (products?.length)
    $('content').append(
      el(
        'div',
        'ui-toolbar tools',
        '相关合成演练',
        ...products.map((p) => button(p.name, () => openProducts(p.id), ''))
      )
    );
  $('content').append(result);
  function run() {
    trace.direction = direction.value;
    trace.depth = Number(depth.value);
    trace.candidates = candidates.checked;
    const params = {
      id: node.id,
      direction: trace.direction,
      depth: trace.depth,
      includeCandidates: Number(trace.candidates),
    };
    request(
      'trace',
      '/api/trace',
      params,
      result,
      (data) => {
        const peers = new Map([[node.id, node], ...data.items.map((item) => [item.node.id, item.node])]);
        result.replaceChildren(
          el(
            'p',
            'hint',
            '返回 ' +
              count(data.items.length) +
              ' 项' +
              (data.truncated ? '，结果已截断，请选择中间资产继续追溯。' : '。')
          )
        );
        if (!data.items.length) result.append(message('所选方向和深度内没有可追溯的关系。'));
        else
          result.append(
            table(
              ['层级', '追溯资产与演练产品', '上一步资产', '本段状态', '关系及证据'],
              data.items.map((item) => [
                '第 ' + item.depth + ' 层',
                el(
                  'div',
                  '',
                  nodeLink(item.node),
                  ...(item.products || []).map((p) =>
                    el(
                      'div',
                      '',
                      button('演练 · ' + p.name, () => openProducts(p.id))
                    )
                  )
                ),
                peers.has(item.from) ? nodeLink(peers.get(item.from)) : item.from,
                el(
                  'div',
                  '',
                  badge(item.via.status),
                  item.tentative && el('div', 'pending', '路径含待核实关系')
                ),
                el('div', '', kind(item.via), evidence(item.via)),
              ]),
              'relations'
            )
          );
      },
      run
    );
  }
  for (const control of [direction, depth, candidates]) control.addEventListener('change', run);
  run();
}

function openDialog(title, ...contents) {
  $('dialog-heading').textContent = title;
  $('dialog-body').replaceChildren(...contents.filter(Boolean));
  $('dialog-body').scrollTop = 0;
  $('inspector').showModal();
}
function openSources() {
  const definitions = {
    direct: '有结构对应或投影依据，未确认业务取值。',
    candidate: '关系尚待核实，默认不纳入影响分析。',
    mapped: '概念地图中的对象关系，不等同于字段传值。',
  };
  const scope = summary.scope;
  openDialog(
    '来源与范围',
    el('h3', '', '目录与追溯范围'),
    scope &&
      el(
        'p',
        'hint',
        '本版本覆盖 ' +
          count(scope.physicalTables) +
          ' 个物理表或视图。顶部各层为总数，含 ' +
          count(scope.allEmpty) +
          ' 个全空列。字段使用汇总中，有采集记录且本列有值数为零才计作全空，无记录或查询失败仍为未知。'
      ),
    scope &&
      el(
        'p',
        'hint',
        '当前字段关系 ' +
          count(scope.fieldRelations) +
          ' 条，另有地图对象关系 ' +
          count(summary.statuses.mapped) +
          ' 条、历史字段关系 ' +
          count(scope.legacyRelations) +
          ' 条。任一端涉及已排除字段的关系只供历史追溯。'
      ),
    el('p', 'hint', '资产目录默认隐藏已排除项。勾选“包含已排除项”可查阅相应结构，影响分析始终跳过这些资产。'),
    el('h3', '', '关系状态（含历史关系）'),
    table(
      ['状态', '关系数', '适用范围'],
      Object.entries(definitions).map(([key, text]) => [badge(key), count(summary.statuses[key]), text])
    ),
    el('h3', '', '来源摘要'),
    el('p', 'hint', '目录版本 · ', el('code', '', summary.version)),
    table(
      ['来源', '标识', '摘要'],
      summary.sources.map((s) => [s.label, s.id, el('code', '', s.digest)])
    )
  );
}
function openProducts(productId) {
  const selector = el(
    'select',
    'ui-input',
    ...summary.products.map((product) => option(product.id, product.name))
  );
  if (productId) selector.value = productId;
  const result = el('div');
  openDialog(
    '数据产品 · 合成演练',
    el('div', 'ui-toolbar tools', el('label', '', '演练产品', selector)),
    el(
      'p',
      'hint',
      '以下仅为内置合成行。关联键来自演练契约，不证明真实业务表已关联。悬停查看字段标识，点击可回到资产目录追溯。'
    ),
    result
  );
  function load() {
    request('product', '/api/product', { id: selector.value }, result, renderProduct, load);
  }
  function renderProduct(product) {
    const { columns, lineage, issues, rows, fieldLabels } = product;
    const sources = new Map(lineage.rows.map((entry) => [entry.row, entry.sources]));
    const origins = new Map(lineage.columns.map((c) => [c.name, c.input]));
    result.replaceChildren(
      el(
        'div',
        'legend',
        el('span', 'tag direct', '输出 ' + count(product.accepted) + ' 行'),
        el('span', 'tag candidate', '隔离 ' + count(product.rejected) + ' 行')
      )
    );
    result.append(el('h3', '', '合成结果与输入行号'));
    if (rows.length) {
      const header = ['输出行', ...columns.map((c) => c.name), '来源及行号'];
      result.append(
        el(
          'div',
          'table-wrap',
          table(
            header,
            rows.map((row, i) => [
              i + 1,
              ...columns.map((c) => (row[c.name] == null ? 'NULL' : String(row[c.name]))),
              Object.entries(sources.get(i + 1) || {})
                .map(([input, n]) => input + ' · ' + n)
                .join('，') || '未提供',
            ])
          )
        )
      );
    } else result.append(message('本次演练没有输出行。'));
    result.append(
      el('h3', '', '输出字段来源'),
      table(
        ['输出列', '类型', '允许为空', '输入', '对应物理字段'],
        columns.map((c) => [
          c.name,
          c.type,
          c.nullable ? '是' : '否',
          origins.get(c.name),
          fieldLink(c.fieldId || c.node.id, fieldLabels, c.node),
        ])
      )
    );
    result.append(
      el('h3', '', '输入与唯一键'),
      table(
        ['输入', '参与字段', '唯一键'],
        lineage.inputs.map((input) => [
          input.id,
          fieldLinks(input.fieldIds, fieldLabels),
          fieldLinks(input.keyFieldIds, fieldLabels),
        ]),
        'input-fields'
      )
    );
    if (lineage.joins.length) {
      result.append(
        el('h3', '', '演练契约中的关联条件'),
        table(
          ['关联输入', '左侧字段', '右侧字段'],
          lineage.joins.flatMap((join) =>
            join.on.map((pair) => [
              join.input,
              fieldLink(pair.leftFieldId, fieldLabels),
              fieldLink(pair.rightFieldId, fieldLabels),
            ])
          )
        )
      );
    }
    result.append(el('h3', '', '隔离明细'));
    if (issues.length)
      result.append(
        table(
          ['输入', '行号', '原因代码', '说明'],
          issues.map((i) => [i.input, i.row, i.code, i.reason])
        )
      );
    else result.append(el('p', 'hint', '本次演练没有隔离行。'));
    if (product.revision) result.append(el('p', 'hint', '演练版本 · ', el('code', '', product.revision)));
  }
  selector.addEventListener('change', load);
  load();
}

function renderSteps(column) {
  if (!column?.steps?.length) return el('p', 'hint', '当前列未提供分层路径。');
  const stages = { ods: '原始数据', dwd: '明细', dws: '汇总', ads: '应用' };
  const route = el('ol', 'model-path');
  const feeds = column.steps[0].source;
  if (Array.isArray(feeds) && feeds.length) {
    route.append(el('li', '', '演练输入', el('code', '', feeds.join('、'))));
  }
  for (const step of column.steps) {
    const title = [step.layer.toUpperCase(), stages[step.layer]].filter(Boolean).join(' · ');
    route.append(el('li', '', title, el('code', '', step.id)));
  }
  return route;
}

function openServices() {
  const panel = el('section');
  openDialog('共享服务 · 只读目录', panel);
  function load() {
    request(
      'services',
      '/api/services',
      {},
      panel,
      (data) => {
        if (!data.available) {
          panel.replaceChildren(
            el('h3', '', '目录尚未就绪'),
            message(data.reason || '当前版本没有可展示的共享服务。', load)
          );
          return;
        }
        const { metrics, tags, views, alerts } = data;
        let selectedView = views[0]?.id,
          selectedColumn,
          lookup = '';
        const tabs = element('nav', 'ui-nav tabs');
        tabs.setAttribute('aria-label', '共享服务类别');
        const content = el('div', 'service-content');
        panel.replaceChildren(
          el(
            'div',
            'legend',
            el('span', 'tag direct', '演练目录已就绪'),
            '服务版本',
            el('code', '', data.revision)
          ),
          el(
            'p',
            'hint',
            '仅展示本机合成演练的目录和告警。查阅目录不授予取数权限，指标口径仍以业务确认为准。'
          ),
          tabs,
          content
        );
        function tab(name, render) {
          const btn = button(
            name,
            () => {
              for (const other of tabs.children) other.setAttribute('aria-pressed', String(other === btn));
              $('dialog-body').scrollTop = 0;
              content.replaceChildren();
              render();
            },
            ''
          );
          tabs.append(btn);
          return btn;
        }
        function viewLinks(item, key) {
          const matches = views.filter((view) => view[key]?.includes(item.id));
          return matches.length
            ? el(
                'div',
                '',
                ...matches.map((view) =>
                  button(
                    view.name + ' ›',
                    () => {
                      selectedView = view.id;
                      selectedColumn = item.id;
                      viewTab.click();
                      viewTab.focus();
                    },
                    'plain view-link'
                  )
                )
              )
            : '未列出';
        }
        tab('指标与标签', () => {
          const search = element('input', 'ui-input lookup');
          search.type = 'search';
          search.placeholder = '按名称、标识或定义筛选';
          search.autocomplete = 'off';
          search.value = lookup;
          const lists = el('div');
          content.append(el('label', '', '查找指标和标签', search), lists);
          function update() {
            lookup = search.value;
            const term = lookup.trim().toLowerCase();
            const match = (item) =>
              [item.name, item.id, item.definition].join(' ').toLowerCase().includes(term);
            const measures = metrics.filter(match);
            const labels = tags.filter(match);
            const identity = (item) => el('div', '', item.name, el('code', 'detail-text', item.id));
            lists.replaceChildren(
              el('h3', '', '指标 · ' + count(measures.length)),
              measures.length
                ? table(
                    ['指标', '定义', '单位', '版本', '状态', '引用视图'],
                    measures.map((item) => [
                      identity(item),
                      item.definition,
                      item.unit,
                      item.version,
                      item.status === 'synthetic' ? labeled('span', '合成演练', 'tag mapped') : item.status,
                      viewLinks(item, 'metricIds'),
                    ])
                  )
                : el('p', 'hint', '没有匹配的指标。'),
              el('h3', '', '标签 · ' + count(labels.length)),
              labels.length
                ? table(
                    ['标签', '定义', '引用视图'],
                    labels.map((item) => [identity(item), item.definition, viewLinks(item, 'tagIds')])
                  )
                : el('p', 'hint', '没有匹配的标签。')
            );
          }
          search.addEventListener('input', update);
          update();
        });
        const viewTab = tab('共享视图 · ' + count(views.length), () => {
          if (!views.length) return content.append(message('当前目录未列出共享视图。'));
          const select = el(
            'select',
            'ui-input view-select',
            ...views.map((view) => option(view.id, view.name))
          );
          select.value = selectedView;
          const columns = element('select', 'ui-input step-select');
          const path = el('div', 'path-container');
          path.setAttribute('aria-live', 'polite');
          const fields = el('div');
          content.append(
            el('div', 'row', el('label', '', '选择视图', select), el('label', '', '合成演练列血缘', columns)),
            path,
            fields
          );
          function updatePath() {
            selectedColumn = columns.value;
            const view = views.find((item) => item.id === selectedView);
            path.replaceChildren(renderSteps(view.columns.find((column) => column.name === selectedColumn)));
            for (const row of fields.querySelectorAll('tbody tr')) {
              row.classList.toggle('highlight', row.firstChild.textContent === selectedColumn);
            }
          }
          function update() {
            selectedView = select.value;
            const view = views.find((item) => item.id === selectedView);
            const names = view.metricIds.map((id) => metrics.find((metric) => metric.id === id)?.name || id);
            const labels = (view.tagIds || []).map((id) => tags.find((tag) => tag.id === id)?.name || id);
            columns.replaceChildren(...view.columns.map((column) => option(column.name, column.name)));
            if (view.columns.some((column) => column.name === selectedColumn)) columns.value = selectedColumn;
            fields.replaceChildren(
              el(
                'p',
                'hint',
                '视图 · ',
                el('code', '', view.id),
                '　　引用指标 · ',
                names.join('、') || '未列出',
                '　　引用标签 · ',
                labels.join('、') || '未列出'
              ),
              el(
                'p',
                'hint',
                '悬停查看字段标识，点击来源可追溯字段。敏感标识仅适用于合成演练。可见列和脱敏方式由独立网关按授权确定。'
              ),
              table(
                ['列名', '类型', '演练标识', '字段来源'],
                view.columns.map((column) => [
                  column.name,
                  column.type,
                  column.sensitive == null
                    ? '未标明'
                    : column.sensitive
                      ? el('span', 'tag candidate', '敏感列')
                      : '普通列',
                  fieldLinks(column.fieldIds, data.fieldLabels),
                ])
              )
            );
            updatePath();
          }
          select.addEventListener('change', update);
          columns.addEventListener('change', updatePath);
          update();
        });
        tab('质量告警 · ' + count(alerts.length), () => {
          content.append(
            el('p', 'hint', '告警来自合成演练，不表示生产系统发生同类问题。'),
            alerts.length
              ? table(
                  ['级别', '代码', '说明'],
                  alerts.map((alert) => [
                    el(
                      'span',
                      alert.level === 'error' ? 'tag critical' : 'tag candidate',
                      { warning: '警告', error: '错误', info: '提示' }[alert.level] || alert.level
                    ),
                    el('code', '', alert.code),
                    alert.message,
                  ])
                )
              : message('本次合成演练未列出质量告警。')
          );
        });
        tab('API 使用说明', () => {
          content.append(
            el('h3', '', '在独立供数网关查找和读取视图'),
            el(
              'p',
              'hint',
              '仅供已获授权的调用方在本机使用合成身份演练。以下请求路径属于独立网关，本页不发起取数请求。'
            ),
            el('h3', '', '1. 获取授权范围内的视图'),
            el('code', 'endpoint', 'GET /api/v1/views'),
            el('p', 'hint', '核对网关返回的视图标识、版本和可见列。'),
            el('h3', '', '2. 按版本和所需列分页读取'),
            el(
              'code',
              'endpoint',
              'GET /api/v1/query?id={视图标识}&revision={版本}&columns={列名列表}&offset=0&limit=30'
            ),
            el(
              'p',
              'hint',
              '列名用英文逗号分隔，不重复填写。offset 从 0 起，limit 为每页 1 至 100 行。替换占位符并对参数值进行 URL 编码。'
            ),
            el('p', 'hint', '版本变化时重新获取视图和可见列，避免混用不同版本的结果。')
          );
        });
        tabs.firstChild.click();
      },
      load
    );
  }
  load();
}

function scheduleSearch() {
  clearTimeout(searchTimer);
  resetSelection();
  $('list').replaceChildren(message('等待搜索…'));
  searchTimer = setTimeout(() => loadList(), 260);
}
$('search-form').addEventListener('submit', (event) => {
  event.preventDefault();
  if (!composing) loadList();
});
$('search').addEventListener('input', (event) => {
  if (!composing && !event.isComposing) scheduleSearch();
});
$('search').addEventListener('compositionstart', () => {
  composing = true;
  clearTimeout(searchTimer);
});
$('search').addEventListener('compositionend', () => {
  composing = false;
  scheduleSearch();
});
$('excluded').addEventListener('change', () => loadList());
$('system').addEventListener('change', () => loadList());
$('reset').addEventListener('click', () => {
  setLayer('');
  $('system').value = $('search').value = '';
  $('excluded').checked = false;
  loadList();
  $('search').focus();
});
$('refresh').addEventListener('click', refresh);
$('sources').addEventListener('click', openSources);
$('services').addEventListener('click', openServices);
$('products').addEventListener('click', () => openProducts());
$('dismiss').addEventListener('click', () => $('inspector').close());
$('inspector').addEventListener('close', () => cancel('product', 'services'));
document.addEventListener('keydown', (event) => {
  if (
    event.key !== '/' ||
    event.defaultPrevented ||
    event.isComposing ||
    event.repeat ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    event.shiftKey ||
    event.target.isContentEditable ||
    event.target.closest?.('input, textarea, select, dialog') ||
    $('workspace').hidden ||
    $('inspector').open
  )
    return;
  event.preventDefault();
  $('search').focus();
});
refresh();
