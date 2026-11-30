const MAX_CODES = 5000;
const MAX_ROWS = 60000;
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MODES = {part: '零件编号', order: '生产订单号'};
const DECIMAL_PLACES = 10;
const QUANTITY_SCALE = 10n ** BigInt(DECIMAL_PLACES);

class CheckError extends Error {
  constructor(httpStatus, message) {
    super(message);
    this.httpStatus = httpStatus;
  }
}

function parseInput(body) {
  if (!body || typeof body.mode !== 'string' || !Object.hasOwn(MODES, body.mode) || typeof body.codes !== 'string') {
    throw new CheckError(400, '请选择查询类型，并粘贴 Excel 中的一列编号。');
  }
  const codes = new Set();
  let inputCount = 0;
  let firstValue = true;
  for (const [line, raw] of body.codes.split(/\r\n|\n|\r/).entries()) {
    const code = raw.trim();
    if (!code) continue;
    if (raw.includes('\t')) throw new CheckError(400, `第 ${line + 1} 行包含多列。请在 Excel 中只复制一列。`);
    if (firstValue && Object.values(MODES).includes(code)) {
      if (code !== MODES[body.mode]) throw new CheckError(400, `表头为「${code}」，请选择对应的查询类型。`);
      firstValue = false;
      continue;
    }
    firstValue = false;
    if (code.length > 120 || /\p{Cc}/u.test(code)) {
      throw new CheckError(400, `第 ${line + 1} 行编号无效，编号最多 120 个字符。`);
    }
    if (++inputCount > MAX_CODES) throw new CheckError(400, `一次最多检查 ${MAX_CODES} 行编号，请分批粘贴。`);
    codes.add(code);
  }
  if (!inputCount) throw new CheckError(400, '请粘贴至少一行编号。');
  return {mode: body.mode, codes: [...codes], inputCount};
}

function quantityUnits(value) {
  if (typeof value !== 'string' || !/^-?\d+(\.\d{1,10})?$/.test(value)) throw new Error('INVALID_SOURCE_QUANTITY');
  const [whole, fraction = ''] = value.replace(/^-/, '').split('.');
  const units = BigInt(whole) * QUANTITY_SCALE + BigInt(fraction.padEnd(DECIMAL_PLACES, '0'));
  return value.startsWith('-') ? -units : units;
}

function displayQuantity(units) {
  const absolute = units < 0n ? -units : units;
  const fraction = (absolute % QUANTITY_SCALE).toString().padStart(DECIMAL_PLACES, '0').replace(/0+$/, '');
  return `${units < 0n ? '-' : ''}${absolute / QUANTITY_SCALE}${fraction ? '.' + fraction : ''}`;
}

function materialResult(source, referenceConflict, required, issued, audited) {
  if (source.detailId === null) return ['missing', '未找到对应生产明细'];
  if (referenceConflict || source.partConflict || !source.productionOrder) {
    return ['review', '编号对应的生产明细不唯一或存在引用冲突'];
  }
  if (![3, 4].includes(source.productionStatus)) return ['review', '生产明细当前未处于已审核或已关闭状态'];
  if (source.allocationCount === null) return ['review', '未取得订单用料清单'];
  if (!source.materialCode || required === null || source.negativeRequirement) {
    return ['review', '物料编码或订单应领数量依据不足'];
  }
  if (source.specialSupply || source.replacement) return ['review', '供应方式或替代用料需核查'];
  if (source.issueConflict) return ['review', '出库单的引用、方向或数量需核查'];
  if (required === 0n) return issued === 0n && audited === 0n
    ? ['zero', '应领量为零']
    : ['review', '应领量为零，存在非零出库净量'];
  if (issued < required) return ['short', source.issueCount ? '抵扣退料后净出库量不足' : '未见对应材料出库单'];
  if (audited < required) return ['open', '含开立单，净出库已足额'];
  return ['ready', '已审核净出库已足额'];
}

function buildResults(input, records) {
  const byInput = input.codes.map(() => []);
  for (const record of records) {
    const group = byInput[record.lookupIndex];
    if (!group) throw new Error('INVALID_SOURCE_LOOKUP_INDEX');
    group.push(record);
  }
  const counts = {ready: 0, open: 0, short: 0, review: 0, missing: 0};
  const rows = [];
  const summaries = byInput.map((group, inputIndex) => {
    if (!group.length) throw new Error('INCOMPLETE_SOURCE_RESULT');
    const detailIds = new Set();
    const orderIds = new Set();
    for (const {detailId, orderId} of group) {
      if (detailId === null) continue;
      detailIds.add(detailId);
      orderIds.add(orderId);
    }
    const conflict = orderIds.size > 1 || (input.mode === 'part' && detailIds.size > 1);
    const positives = new Set();
    const statuses = new Set();
    let materialCount = 0;
    let shortCount = 0;
    let openCount = 0;
    let reviewCount = 0;
    for (const source of group) {
      const required = source.required === null ? null : quantityUnits(source.required);
      const issued = quantityUnits(source.issued);
      const audited = quantityUnits(source.audited);
      const [status, reason] = materialResult(source, conflict, required, issued, audited);
      if (source.allocationCount !== null) materialCount++;
      if (required > 0n) positives.add(source.detailId);
      if (status === 'short') shortCount++;
      if (status === 'open') openCount++;
      if (status === 'review') reviewCount++;
      statuses.add(status);
      rows.push({
        inputIndex, partCode: source.partCode, productionOrder: source.productionOrder,
        lineNumber: source.lineNumber, productCode: source.productCode,
        materialCode: source.materialCode, materialName: source.materialName, unit: source.unit,
        required: required === null ? null : displayQuantity(required),
        issued: source.allocationCount === null ? null : displayQuantity(issued),
        audited: source.allocationCount === null ? null : displayQuantity(audited),
        shortage: status === 'short' ? displayQuantity(required - issued) : null,
        issueCount: source.issueCount, openCount: source.openCount, status, reason
      });
    }
    let status = 'ready';
    if (!detailIds.size) status = 'missing';
    else if (statuses.has('short')) status = 'short';
    else if (statuses.has('review') || positives.size !== detailIds.size) status = 'review';
    else if (statuses.has('open')) status = 'open';
    counts[status]++;
    return {
      code: input.codes[inputIndex], status, productionOrder: orderIds.size === 1 ? group[0].productionOrder : null,
      lineNumber: detailIds.size === 1 ? group[0].lineNumber : null, detailCount: detailIds.size,
      materialCount, shortCount, openCount, reviewCount
    };
  });
  return {summaries, rows, counts};
}

async function readBody(request) {
  const tooLarge = () => new CheckError(413, '粘贴内容过大，请分批检查。');
  if (Number(request.headers['content-length']) > MAX_BODY_BYTES) throw tooLarge();
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({destroyOnReturn: false})) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw tooLarge();
    chunks.push(chunk);
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(Buffer.concat(chunks, size)));
  } catch {
    throw new CheckError(400, '未能读取粘贴内容，请重新提交。');
  }
}

export function createMaterialReadinessHandler({readRows} = {}) {
  let running = 0;
  return async (request, response) => {
    function send(status, payload, headers = {}) {
      if (response.destroyed) return;
      response.writeHead(status, {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers});
      response.end(JSON.stringify(payload));
    }
    if (request.method !== 'POST') return send(405, {error: '请从齐套性检查页面提交。'}, {Allow: 'POST'});
    if (request.headers['x-requested-with'] !== 'order-reconciliation' ||
        !/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] || '')) {
      request.resume();
      return send(415, {error: '请从齐套性检查页面提交。'});
    }
    if (!readRows) {
      request.resume();
      return send(503, {error: '当前服务未配置用友只读连接。'});
    }
    try {
      const input = parseInput(await readBody(request));
      if (running >= 2) throw new CheckError(429, '当前有其他批量检查正在运行，请稍后重试。');
      const controller = new AbortController();
      const cancel = () => controller.abort();
      response.once('close', cancel);
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(45000)]);
      running++;
      try {
        const startedAt = new Date().toISOString();
        const records = await readRows({mode: input.mode, codes: input.codes, rowLimit: MAX_ROWS, signal});
        signal.throwIfAborted();
        if (records.length > MAX_ROWS) throw new CheckError(422, '结果超过 60,000 行，请减少本次输入编号后重试。');
        const result = buildResults(input, records);
        send(200, {...result, mode: input.mode, inputCount: input.inputCount, startedAt, checkedAt: new Date().toISOString()});
      } catch (error) {
        signal.throwIfAborted();
        throw error;
      } finally {
        running--;
        response.off('close', cancel);
      }
    } catch (error) {
      if (error instanceof CheckError) {
        request.resume();
        return send(error.httpStatus, {error: error.message});
      }
      if (error?.code === 'ETIMEOUT' || error?.name === 'TimeoutError') {
        return send(504, {error: '用友查询超时，请减少本次编号数量或稍后重试。'});
      }
      if (error?.message === 'READINESS_SOURCE_CHANGED') {
        return send(409, {error: '检查期间生产明细发生变化，请重新检查。'});
      }
      send(503, {error: '本次未能完成用友读取，请稍后重试。'});
    }
  };
}
