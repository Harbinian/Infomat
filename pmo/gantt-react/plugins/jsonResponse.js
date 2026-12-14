export function json(res, statusCode, payload) {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload));
}

export function errorJson(res, statusCode, code, message, extra = {}) {
  json(res, statusCode, { ok: false, error: { code, message, ...extra } });
}
