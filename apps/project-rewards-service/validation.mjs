export class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function requireValue(condition, message, status = 400) {
  if (!condition) throw new RequestError(status, message);
}

export function requiredText(value, label, limit = 200) {
  requireValue(typeof value === 'string' && value.trim().length > 0 && value.trim().length <= limit,
    `${label}须填写且不超过${limit}字。`);
  return value.trim();
}

export function timestamp(value, label) {
  requireValue(typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value, `${label}格式无效。`);
  return value;
}
