// Offline comparison with the JSON edition from /api/master/editions/employees/current/download.
// The export has four columns. It cannot establish login identity or assign change roles.
import { check } from './security.mjs';

const headers = ['工号', '姓名', '所属部门', '在职状态'];
const active = new Set(['在职', '在职已转正', '在职试用期', '在职实习期']);
const inactive = new Set(['离职', '停职', '停用']);
const text = (value) =>
  typeof value === 'string' && value.length > 0 && value.trim() === value && !/[\x00-\x1f\x7f]/.test(value);
const identifier = (value) => text(value) && !/\s/.test(value);

function employeesByNumber(feed) {
  check(
    feed?.title === '当前完整员工名录' &&
      Array.isArray(feed.headers) &&
      feed.headers.length === headers.length &&
      headers.every((header, i) => feed.headers[i] === header) &&
      text(feed.syncedAt) &&
      Number.isFinite(Date.parse(feed.syncedAt)) &&
      Array.isArray(feed.rows) &&
      feed.rows.length > 0,
    500,
    'EMPLOYEE_FEED_INVALID'
  );
  const employees = new Map();
  for (const row of feed.rows) {
    check(Array.isArray(row) && row.length === headers.length, 500, 'EMPLOYEE_FEED_INVALID');
    const [number, name, department, status] = row;
    // A person without a department can occur in the export but cannot match an assignment.
    check(
      identifier(number) &&
        text(name) &&
        (department === '' || text(department)) &&
        (active.has(status) || inactive.has(status)),
      500,
      'EMPLOYEE_FEED_INVALID'
    );
    check(!employees.has(number), 500, 'EMPLOYEE_DUPLICATE_NUMBER');
    employees.set(number, { name, department, status });
  }
  return employees;
}

function numbersBySubject(links) {
  check(Array.isArray(links) && links.length > 0, 500, 'EMPLOYEE_LINKS_INVALID');
  const subjects = new Map(),
    numbers = new Set();
  for (const link of links) {
    check(
      link &&
        !Array.isArray(link) &&
        Object.keys(link).length === 2 &&
        Object.hasOwn(link, 'subject') &&
        Object.hasOwn(link, 'employee_no') &&
        identifier(link.subject) &&
        identifier(link.employee_no),
      500,
      'EMPLOYEE_LINKS_INVALID'
    );
    check(!subjects.has(link.subject) && !numbers.has(link.employee_no), 500, 'EMPLOYEE_AMBIGUOUS_LINK');
    subjects.set(link.subject, link.employee_no);
    numbers.add(link.employee_no);
  }
  return subjects;
}

// Assignment validation and authorization stay in principal.mjs. Compare exact strings only.
export function checkEmployees(assignments, employeeFeed, links) {
  check(Array.isArray(assignments) && assignments.length > 0, 500, 'EMPLOYEE_ASSIGNMENTS_INVALID');
  const employees = employeesByNumber(employeeFeed);
  const numbers = numbersBySubject(links);
  const seen = new Set();
  for (const entry of assignments) {
    check(
      identifier(entry?.id) &&
        !seen.has(entry.id) &&
        text(entry.department) &&
        (entry.name === undefined || text(entry.name)),
      500,
      'EMPLOYEE_ASSIGNMENTS_INVALID'
    );
    seen.add(entry.id);
    check(numbers.has(entry.id), 500, 'EMPLOYEE_LINK_MISMATCH');
    const employee = employees.get(numbers.get(entry.id));
    check(employee, 500, 'EMPLOYEE_NOT_FOUND');
    check(active.has(employee.status), 500, 'EMPLOYEE_INACTIVE');
    check(employee.department === entry.department, 500, 'EMPLOYEE_DEPARTMENT_MISMATCH');
    check(entry.name === undefined || employee.name === entry.name, 500, 'EMPLOYEE_NAME_MISMATCH');
  }
  check(numbers.size === seen.size, 500, 'EMPLOYEE_LINK_MISMATCH');
  return { checked: seen.size };
}
