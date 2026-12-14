export function validateQueryKeys(params, allowed) {
  for (const key of params.keys()) {
    if (!allowed.includes(key) || params.getAll(key).length !== 1) throw new Error('INVALID_QUERY');
  }
}

export function readPagination(params) {
  const page = Number(params.get('page') || 1);
  const pageSize = Number(params.get('pageSize') || 50);
  if (!Number.isSafeInteger(page) || page < 1 || page > 1000000 || ![20, 50, 100].includes(pageSize)) {
    throw new Error('INVALID_PAGE');
  }
  return { page, pageSize };
}
