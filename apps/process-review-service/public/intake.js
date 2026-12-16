import { escape as e, button, heading, empty, options, openDialog, dateTime } from './ui.js';
import { activeBaselines } from './batch-versions.js';

const statuses = {
  assigned: '未提交',
  submitted: '待审校',
  returned: '待补充',
  ready: '已审校',
  transferred: '已转入评审',
};
const events = {
  assigned: '下达任务',
  submitted: '提交来稿',
  returned: '退回补充',
  ready: '完成审校',
  transferred: '转入评审计划',
};
const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
const late = (task, date) => ['assigned', 'returned'].includes(task.status) && task.due < date;
const names = (items) => items.map((value) => ({ value, label: value }));
const act = (label, action, id = '', props = {}) => button(label, 'intake-' + action, id, props);
const badge = (status) => `<span class="in-badge in-${status}">${statuses[status]}</span>`;

function filtered(c, status = c.filters.intake.status) {
  const { department, query } = c.filters.intake;
  const now = today();
  return c.state.intakeTasks
    .filter(
      (t) =>
        (!department || t.department === department) &&
        (!status || (status === 'late' ? late(t, now) : status === t.status)) &&
        [t.title, t.department, ...t.versions.map((v) => v.name)].some((s) =>
          s.toLowerCase().includes(query.trim().toLowerCase())
        )
    )
    .sort((a, b) => b.events.at(-1).at.localeCompare(a.events.at(-1).at));
}

function details(c, t) {
  const pmo = c.role('pmo'),
    latest = t.versions.at(-1),
    last = t.events.at(-1);
  const locked = c.state.reviewRound?.retainOnly;
  const actions = [];
  if (pmo && ['submitted', 'ready'].includes(t.status)) {
    actions.push(act('退回补充', 'return', t.id));
    if (t.status === 'submitted') actions.push(act('完成审校', 'ready', t.id, { primary: true }));
    else actions.push(act('转入评审计划', 'transfer', t.id, { primary: true, disabled: locked }));
  }
  if (!pmo && ['assigned', 'returned'].includes(t.status))
    actions.push(act(latest ? '补交新版' : '提交 JSON', 'submit', t.id, { primary: true }));
  const batch = c.state.batches.find((b) => b.id === t.batchId);
  return `<aside class="in-detail" aria-label="任务详情">
    <div class="in-line"><strong>任务详情</strong>${badge(t.status)}</div>
    <h2>${e(t.title)}</h2><p>${e(t.department)} · 提交期限 ${e(t.due)}</p>
    ${t.note ? `<p class="in-remark">${e(t.note)}</p>` : ''}
    ${t.status === 'returned' ? `<div class="in-return-note"><b>请补充</b><br>${e(last.note)}</div>` : ''}
    ${locked && t.status === 'ready' ? '<p>本轮评审清单已锁定。来稿已保留，请待可接收新材料的批次开放后再转入。</p>' : ''}
    ${batch ? `<p>转入记录 · ${e(batch.title)} · ${e(c.materialName(t.materialId))}</p>` : ''}
    <div class="button-row">${actions.join('')}</div>
    ${
      latest
        ? `<h3>最近来稿</h3>
      <div class="in-line"><b>${e(latest.processName)}</b><a download href="/api/intake/files/${latest.id}">下载原件</a></div>
      <p>${e(latest.name)} · ${e(latest.revision)}</p>
      ${latest.note ? `<p class="in-remark">${e(latest.note)}</p>` : ''}
      <details class="in-check" ${latest.reviewCount ? 'open' : ''}><summary>格式检查通过 · ${latest.reviewCount} 项需核对</summary>
      ${latest.reviewCount ? `<ol>${latest.review.map((r) => `<li title="${e(r.path)}">${e(r.message)}</li>`).join('')}</ol>` : '请另行核对实际业务和依据。'}
      ${latest.reviewCount > latest.review.length ? '仅显示前 30 项，请下载原件复核。' : ''}</details>`
        : '<p>尚未收到文件。</p>'
    }
    <h3>办理记录</h3>
    ${[...t.events]
      .reverse()
      .map((item) => {
        const v = item.status === 'submitted' && t.versions.find((v) => v.id === item.versionId);
        return `<div class="in-event"><b>${events[item.status]}</b> · ${e(c.userName(item.actorId))}
        <small>${dateTime(item.at)}</small>${item.note ? `<p>${e(item.note)}</p>` : ''}
        ${
          v
            ? `<a download href="/api/intake/files/${v.id}">${e(v.name)} · ${e(v.revision)}</a>
        ${v.note ? `<p>${e(v.note)}</p>` : ''}<small>SHA-256 · ${e(v.sha256)}</small>`
            : ''
        }</div>`;
      })
      .join('')}</aside>`;
}

export function renderIntake(c) {
  if (!c.intakeEnabled) return empty('本服务尚未启用收稿功能。', '请核对服务端版本。');
  if (!c.role('pmo') && !c.role('representative')) return empty('请选择 PMO 协调员或部门代表查看收稿箱。');
  const pmo = c.role('pmo'),
    tasks = c.state.intakeTasks,
    filter = c.filters.intake;
  const scope = filtered(c, ''),
    rows = filtered(c),
    active = rows.find((t) => t.id === c.view.intakeId) || rows[0],
    now = today();
  const stats = Object.entries({ all: '应交任务', ...statuses, late: '已逾期' })
    .map(([key, label]) => {
      const value = key === 'all' ? '' : key;
      const count = scope.filter(
        (t) => !value || (value === 'late' ? late(t, now) : t.status === value)
      ).length;
      return `<button type="button" class="ui-button in-count" data-action="intake-filter" data-id="${value}" aria-pressed="${filter.status === value}"><span>${label}</span><b>${count}</b></button>`;
    })
    .join('');
  return `<div class="intake">${heading(
    '流程收稿箱',
    pmo
      ? '按部门下达任务，逐份审校。部门来稿不会自动进入评审。'
      : '只显示本部门任务。选择流程后，提交由 AI 整理的部门基础 JSON。',
    pmo ? act('下达编制任务', 'assign', '', { primary: true }) : ''
  )}
    <div class="in-stats" data-filter-region="intake-counts" aria-label="任务状态筛选">${stats}</div>
    <div class="in-grid">
      <section class="in-table">
        <div class="ui-toolbar in-tools">${pmo ? `<select class="ui-input" data-filter="intake.department" aria-label="负责部门">${options(names(c.state.departments), filter.department, '全部部门')}</select>` : ''}
          <input class="ui-input" type="search" aria-label="查询任务" data-filter="intake.query" value="${e(filter.query)}" placeholder="搜索流程、部门或文件名">
          ${act('清除筛选', 'clear', '', { small: true })}</div>
        <div data-filter-region="intake-list">
          <div class="in-line in-total"><b>任务清单 · ${rows.length} 项</b>${act('批量下载', 'download', '', { small: true, disabled: !rows.some((t) => t.versions.length) })}</div>
          ${
            rows.length
              ? `<table class="ui-list"><thead><tr><th>流程名称</th><th>负责部门</th><th>提交期限</th><th>收稿状态</th><th>来稿</th></tr></thead><tbody>
          ${rows
            .map(
              (
                t
              ) => `<tr class="${t === active ? 'in-selected' : ''}"><td><button class="ui-button in-select" data-action="intake-open" data-id="${t.id}" aria-pressed="${t === active}">${e(t.title)}</button></td>
          <td>${e(t.department)}</td><td>${e(t.due)}${late(t, now) ? '<small class="in-late">已逾期</small>' : ''}</td>
          <td>${badge(t.status)}</td><td>${t.versions.length ? t.versions.length + ' 版' : '—'}</td></tr>`
            )
            .join('')}
          </tbody></table>`
              : empty(
                  tasks.length ? '没有匹配的任务' : '暂无编制任务',
                  tasks.length
                    ? '请更换筛选条件。'
                    : pmo
                      ? '点击右上角“下达编制任务”，可一次填写多个流程。'
                      : '任务下达后会出现在这里。'
                )
          }
        </div>
      </section>
      <div data-filter-region="intake-detail">${active ? details(c, active) : empty('任务详情', '选择一项任务，查看来稿和办理记录。')}</div>
    </div></div>`;
}

async function filePayload(files) {
  const f = files?.[0];
  if (!f || !/\.json$/i.test(f.name) || f.size > 10 * 1024 * 1024)
    throw new Error('请选择一个不超过 10 MiB 的 JSON 文件。');
  let content;
  try {
    content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await f.arrayBuffer());
  } catch {
    throw new Error('文件读取失败，请重新选择 UTF-8 编码的 JSON。');
  }
  return { name: f.name, content };
}

export function intakeAction(action, id, c) {
  const filter = c.filters.intake;
  if (action === 'open') {
    c.view.intakeId = id;
    return c.render();
  }
  if (action === 'filter' || action === 'clear') {
    if (action === 'clear') Object.assign(filter, { department: '', query: '' });
    filter.status = id;
    return c.render();
  }
  const task = c.state.intakeTasks.find((t) => t.id === id),
    latest = task?.versions.at(-1);
  const actor = c.user.id;
  const common = {
    key: ['intake', action, id, latest?.id].join('-'),
    userId: actor,
    baseRevision: c.state.revision,
    getRevision: () => c.state.revision,
  };
  if (action === 'download') {
    const list = filtered(c)
      .filter((t) => t.versions.length)
      .map((t) => ({
        value: t.versions.at(-1).id,
        label: t.department + ' · ' + t.title + ' · ' + t.versions.at(-1).revision,
      }));
    return openDialog({
      ...common,
      transient: true,
      title: '批量下载来稿',
      submit: '下载 ZIP',
      description: '每项列出本次打开时的最新来稿。最多 100 份，共 64 MiB。压缩包附文件清单。',
      fields: [{ name: 'ids', type: 'checks', label: '选择要下载的原件', choices: list, full: true }],
      onSubmit: async ({ ids }) => {
        if (!ids.length) throw new Error('请至少选择一份来稿。');
        const blob = await c.downloadIntake(ids);
        if (actor !== c.user?.id) throw new Error('身份已切换，请重试。');
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'department-drafts.zip';
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 30000);
      },
    });
  }
  if (action !== 'assign' && !task) throw new Error('请重新选择任务。');
  const notes = (label, required = true) => ({
    name: 'note',
    type: 'textarea',
    label,
    required,
    full: true,
    max: 2000,
  });
  const file = {
    name: 'upload',
    label: '选择部门基础 JSON',
    type: 'file',
    multiple: false,
    full: true,
    help: 'UTF-8 文件，最多 10 MiB。',
  };
  const config = {
    assign: {
      title: '下达编制任务',
      submit: '下达任务',
      description: '同一部门、同一期限的流程可一起下达，每个流程单独收稿。',
      fields: [
        {
          name: 'department',
          type: 'select',
          label: '负责部门',
          choices: names(c.state.departments),
          required: true,
          blank: '请选择部门',
        },
        { name: 'due', type: 'date', label: '提交期限', required: true },
        {
          name: 'titles',
          type: 'textarea',
          label: '流程清单',
          placeholder: '每行一个流程名称',
          required: true,
          full: true,
          rows: 5,
          max: 20000,
        },
        notes('任务说明', false),
      ],
    },
    submit: {
      title: latest ? '补交新版' : '提交部门稿',
      submit: '确认交稿',
      fields: [file, notes('提交说明', false)],
    },
    return: { title: '退回补充', submit: '退回负责部门', fields: [notes('请说明哪里需要补充、需要补什么')] },
    ready: {
      title: '完成审校',
      submit: '确认已审校',
      fields: [notes('审校说明')],
      hint: '确认后仍需另选评审稿，当前文件不会自动转入。',
    },
    transfer: {
      title: '转入评审计划',
      submit: '加入所选批次',
      hint: '请核对文件与来稿的对应关系。仅新增待确认材料，保留原有评审版本。',
      fields: [
        {
          ...file,
          label: '选择审校后的 V8/V9 评审 JSON',
          help: '不能直接使用部门基础稿。评审稿同时受原材料导入大小限制。',
        },
        {
          name: 'batchId',
          type: 'select',
          label: '目标批次',
          required: true,
          full: true,
          blank: '请选择计划中的批次',
          choices: c.state.batches
            .filter((b) => b.status === 'planned' && (!b.materialIds.length || activeBaselines(b).length))
            .map((b) => ({ value: b.id, label: b.title })),
        },
        notes('转入说明'),
      ],
    },
  }[action];
  if (!config) return;
  openDialog({
    ...common,
    ...config,
    description:
      config.description ||
      [task.department, task.title, latest?.revision, config.hint].filter(Boolean).join(' · '),
    onSubmit: async (values, revision) => {
      const { upload, ...payload } = values;
      if (action === 'submit' || action === 'transfer') payload.file = await filePayload(upload);
      if (task) Object.assign(payload, { taskId: task.id, versionId: latest?.id ?? '' });
      if (actor !== c.user?.id) throw new Error('身份已切换，请核对后重试。');
      if (action === 'transfer') {
        let reviewed;
        try {
          reviewed = JSON.parse(payload.file.content.replace(/^\uFEFF/, ''));
        } catch {
          throw new Error('评审文件不是有效的 JSON。');
        }
        const batch = c.state.batches.find((b) => b.id === payload.batchId);
        if (!reviewed?.process?.process_name || !batch) throw new Error('请核对评审稿流程名称和所选批次。');
        if (
          !window.confirm(
            [
              '请核对转入的材料',
              '任务 · ' + task.title,
              '部门稿 · ' + latest.processName + ' / ' + latest.revision,
              '评审稿 · ' + reviewed.process.process_name + ' / ' + reviewed.process.process_ref,
              '目标批次 · ' + batch.title,
              '确认对应关系并作为待确认材料加入？',
            ].join('\n')
          )
        )
          throw new Error('已取消转入，输入已保留。');
      }
      await c.command('intake.' + action, payload, revision);
    },
    onSaved: () => {
      if (action === 'assign') {
        Object.assign(filter, { department: '', query: '', status: '' });
        c.view.intakeId = '';
        c.render();
      }
      c.toast(
        {
          assign: '已下达编制任务。',
          submit: '部门稿已提交。',
          return: '已退回，请部门补充。',
          ready: '已记录审校结果。',
          transfer: '已加入评审计划，材料仍待确认。',
        }[action]
      );
    },
  });
}
