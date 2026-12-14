// Portable read client. No catalog, jobs, host application or SQL dependencies.
export async function connectProducts(origin, { authorization } = {}) {
  const target = new URL(origin);
  if (target.protocol !== 'http:' || target.hostname !== '127.0.0.1' || target.href !== target.origin + '/')
    throw new Error('请指定本机数据中台的回环地址。');
  if (typeof authorization !== 'function') throw new Error('需要应用身份。');
  async function request(route, params = {}) {
    const url = new URL('/api/v1/' + route, target);
    url.search = new URLSearchParams(params);
    const response = await fetch(url, {
      headers: { authorization: await authorization() },
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
    if (response.status === 409) throw new Error('产品版本已变化，请重新取得产品说明。');
    if (!response.ok) throw new Error('数据产品请求失败。');
    const data = await response.json();
    if (data.scope !== 'synthetic') throw new Error('此客户端仅用于本机合成数据演练。');
    return data;
  }
  const { version, items } = await request('views');
  const available = new Map(items.map((item) => [item.id, item]));
  async function read(id, columns, { offset = 0, limit = 30 } = {}) {
    const selected = available.get(id);
    if (
      !selected ||
      !Array.isArray(columns) ||
      !columns.length ||
      new Set(columns).size !== columns.length ||
      !columns.every((name) => selected.columns.some((column) => column.name === name))
    )
      throw new Error('请选用当前产品已声明的输出列。');
    const page = await request('query', {
      id,
      revision: selected.revision,
      columns: columns.join(','),
      offset,
      limit,
    });
    if (
      page.version !== version ||
      page.id !== id ||
      page.revision !== selected.revision ||
      !page.rows.every(
        (row) => Object.keys(row).length === columns.length && columns.every((key) => Object.hasOwn(row, key))
      )
    )
      throw new Error('返回内容与所选产品版本或列不一致。');
    return page;
  }
  return { version, items: structuredClone(items), read };
}
