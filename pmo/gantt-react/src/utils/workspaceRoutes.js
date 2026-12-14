export const taskViews = [
  { key: 'gantt', label: '甘特图' },
  { key: 'tasks', label: '任务清单' },
];

export const deliveryViews = [
  { key: 'deliverables', label: '交付物台账' },
  { key: 'thisweek', label: '本周交付物' },
  { key: 'overdue', label: '延期交付物' },
];

export const boardViews = [
  { key: 'pmo', label: 'PMO 周会' },
  { key: 'weekly-issues', label: '周会事项' },
  { key: 'deliverables', label: '交付跟踪' },
  { key: 'phasegates', label: '阶段门' },
  { key: 'standard-governance', label: '标准治理' },
];

const entries = new Map([
  ['/tasks', 'gantt'],
  ['/weekly-meeting', 'weekly-issues'],
  ['/deliverables', 'thisweek'],
]);
const views = new Set([...taskViews, ...boardViews, ...deliveryViews].map((item) => item.key));

export function workspaceView({ pathname, hash }) {
  if (hash === '#/procedure-dashboard' || hash === '#/procedure') return 'procedure';
  const view = hash?.startsWith('#/') ? hash.slice(2) : '';
  return views.has(view) ? view : entries.get(pathname) || 'gantt';
}
