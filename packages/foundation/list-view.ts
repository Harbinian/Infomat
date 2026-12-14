import { listPage, mountShell, element } from './ui.js';
type MenuItem = { id: string; label: string; visible_roles: string[] };
type Column<TRow> = { key: keyof TRow & string; label: string };
// A subview supplies records and selection handling. Access to records stays server-side.
export function renderList<TRow extends Record<string, unknown>>(
  host: HTMLElement,
  options: {
    menus: MenuItem[];
    current: string;
    roles: string[];
    labels: string[];
    onSelect: (id: string) => void;
    columns: Column<TRow>[];
    rows: TRow[];
    query: string;
    onFilter: (text: string) => void;
  }
) {
  const filters = element('form', 'ui-form ui-toolbar');
  const input = element('input', 'ui-input');
  input.type = 'search';
  input.value = options.query;
  input.setAttribute('aria-label', '筛选内容');
  filters.append(input, element('button', 'ui-button', '查询'));
  filters.addEventListener('submit', (event) => {
    event.preventDefault();
    options.onFilter(input.value);
  });
  const content = listPage({ filters, columns: options.columns, rows: options.rows });
  const { menus: items, current, roles, labels, onSelect } = options;
  mountShell(host, { items, current, roles, labels, onSelect, content });
}
