import { createHash } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';

const template = '产品制造大纲流转卡';
const header = '产品制造大纲流转卡_主表';
const trace = '产品制造大纲流转卡临时追溯标识_主表';
const fields = [[header, '零件编号'], [header, '制造大纲编号'], [header, '类别质量编号'],
  [trace, '零件编号'], [trace, '二维码'], [trace, '零部件号加质量编号二维码']];
const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex');
const maxImageBytes = 2 * 1024 * 1024;
const maxResponseBytes = 6 * 1024 * 1024;
const indexPageSize = 100;
const maxIndexPages = 4096;
const md5 = text => createHash('md5').update(text, 'utf8').digest('hex');

function requestJson(url, method, headers, body, limit) {
  const transport = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    // Error messages from the network stack may include the signed URL.
    const fail = () => reject(new Error('勤哲开放接口请求失败，未取得证书图像。'));
    const req = transport.request(url, { method, headers, rejectUnauthorized: true,
      signal: AbortSignal.timeout(12000), maxHeaderSize: 16384 }, response => {
      if (response.statusCode !== 200 || Number(response.headers['content-length']) > limit) {
        response.destroy(); return fail();
      }
      const chunks = [];
      let size = 0;
      response.on('error', fail);
      response.on('aborted', fail);
      response.on('data', chunk => {
        size += chunk.length;
        if (size > limit) { response.destroy(); fail(); return; }
        chunks.push(chunk);
      });
      response.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
        catch { fail(); }
      });
    });
    req.on('error', fail);
    req.end(body);
  });
}

function pngBytes(value) {
  if (typeof value !== 'string' || value.length > Math.ceil(maxImageBytes / 3) * 4 ||
      !value.startsWith('iVBORw0KGgo') || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return null;
  const bytes = Buffer.from(value, 'base64');
  if (bytes.length < 45 || bytes.length > maxImageBytes || bytes.toString('base64') !== value ||
      !pngSignature.equals(bytes.subarray(0,8)) || bytes.readUInt32BE(8) !== 13 ||
      bytes.toString('ascii',12,16) !== 'IHDR') return null;
  const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
  if (!width || !height || width * height > 4_000_000) return null;
  let offset = 8, hasImageData = false;
  while (offset + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString('ascii',offset + 4,offset + 8);
    offset += 12 + length;
    if (offset > bytes.length) return null;
    if (type === 'IDAT' && length) hasImageData = true;
    if (type === 'IEND') return hasImageData && length === 0 && offset === bytes.length ? bytes : null;
  }
  return null;
}

function matchOne(list, predicate) {
  const matches = Array.isArray(list) ? list.filter(predicate) : [];
  if (matches.length !== 1) throw new Error('勤哲原表记录或字段未能唯一核对，未取得证书图像。');
  return matches[0];
}

async function locateInstance(query, criteria, rcId) {
  const seen = new Set();
  let total, position, pageSize = indexPageSize;
  const indexFields = fields[0].join('.');
  for (let pageNo = 1; pageNo <= maxIndexPages; pageNo++) {
    const page = await query({...criteria, outerFields:indexFields, pageNo, pageSize});
    if (!Number.isSafeInteger(page.total) || page.total < 1 || !Array.isArray(page.records) ||
        !page.records.length || page.records.length > pageSize ||
        (pageNo > 1 && page.total !== total)) {
      throw new Error('勤哲返回的表单实例清单不完整或总数已变化，未取得证书图像。');
    }
    if (page.pageNo !== pageNo && !(pageNo === 1 && page.pageNo === 0 && page.records.length === page.total)) {
      throw new Error('勤哲返回的实例索引页号不符，未取得证书图像。');
    }
    if (pageNo === 1) {
      total = page.total;
      // If the server caps the first page, explicitly request its effective
      // size thereafter so the next offset is based on the same stride.
      if (page.records.length < total) pageSize = page.records.length;
      if (Math.ceil(total / pageSize) > maxIndexPages)
        throw new Error('勤哲实例索引超过单次核验页数上限，未取得证书图像。');
    }
    if (page.records.length !== Math.min(pageSize, total - seen.size)) {
      throw new Error('勤哲返回的实例索引页行数不符，未取得证书图像。');
    }
    for (const record of page.records) {
      const id = record?.rcId;
      if (typeof id !== 'string' || !id.trim() || id.length > 4000) {
        throw new Error('勤哲原表实例标识无效，未取得证书图像。');
      }
      // Retain a fixed-size key so a long ID on each page cannot exhaust memory.
      const key = createHash('sha256').update(id).digest('base64');
      if (seen.has(key)) {
        throw new Error('勤哲原表实例标识缺失或重复，未取得证书图像。');
      }
      seen.add(key);
      if (id === rcId) position = seen.size;
    }
    // Check all pages for duplicate IDs even when the target was on page one.
    if (seen.size === total) break;
  }
  if (!position) throw new Error('勤哲实例索引中未找到目标表单，未取得证书图像。');
  return {position, total};
}

function readRecord(record, certificate) {
  function values(table) {
    const section = matchOne(record.dts, d => d?.dtName === table);
    const row = matchOne(section.datas, () => true);
    return (field, optional = false) => {
      if (optional && Array.isArray(row?.flds) && !row.flds.some(f => f?.fldName === field)) return null;
      return matchOne(row?.flds, f => f?.fldName === field).value;
    };
  }
  const main = values(header), page = values(trace);
  if (main('零件编号') !== certificate.part || page('零件编号') !== certificate.part ||
      main('制造大纲编号') !== certificate.component || main('类别质量编号') !== certificate.quality) {
    throw new Error('勤哲原表的零件、大纲或质量编号与目标不一致，未取得证书图像。');
  }
  const image = pngBytes(page('零部件号加质量编号二维码'));
  const leftImage = pngBytes(page('二维码', true));
  if (!image) throw new Error('勤哲返回值中没有可读取的组合二维码 PNG，未取得证书图像。');
  return { rcId: record.rcId, part: certificate.part, image, ...(leftImage && {leftImage}) };
}

export function createCertificateReader(env = process.env) {
  const address = env.QUALITY_SYNC_ESWEB_BASE_URL, key = env.QUALITY_SYNC_ESWEB_APP_KEY,
    secret = env.QUALITY_SYNC_ESWEB_APP_SECRET;
  if (!address && !key && !secret) return null;
  if (!address || !key || !secret || !/^[\x21-\x7e]{1,256}$/.test(key) || secret.length > 1024) {
    throw new Error('勤哲证书只读接口配置不完整或无效。');
  }
  let base;
  try { base = new URL(address); } catch { throw new Error('勤哲证书只读接口地址无效。'); }
  const loopback = env.QUALITY_SYNC_MODE === 'isolated' && ['127.0.0.1','[::1]'].includes(base.hostname);
  if ((env.QUALITY_SYNC_MODE === 'isolated' && !loopback) ||
      (base.protocol !== 'https:' && !(loopback && base.protocol === 'http:')) ||
      base.username || base.password || base.search || base.hash) throw new Error('勤哲证书只读接口地址无效。');
  if (!base.pathname.endsWith('/')) base.pathname += '/';
  const tokenEndpoint = new URL('api/GetToken', base), readEndpoint = new URL('api/GetReportData', base);
  let cached, pending;
  async function getToken() {
    if (cached && Date.now() < cached.until) return cached.value;
    if (!pending) pending = (async () => {
      const time = String(Math.floor(Date.now()/1000)), url = new URL(tokenEndpoint);
      url.search = new URLSearchParams({AppKey: key, Timestamp: time, Sign: md5(key + time + secret)}).toString();
      const result = await requestJson(url,'GET',{Accept:'application/json'},undefined,16384);
      if (result?.errcode !== 0 || typeof result.access_token !== 'string' || !/^[\x21-\x7e]{1,2048}$/.test(result.access_token) ||
          !Number.isInteger(result.expires_in) || result.expires_in <= 0) throw new Error('勤哲证书只读接口认证失败。');
      cached = {value: result.access_token, until: Date.now()+Math.max(1, result.expires_in - 60)*1000};
      return cached.value;
    })().finally(() => { pending = undefined; });
    return pending;
  }
  async function query(parameters) {
    const body = JSON.stringify(parameters);
    if (Buffer.byteLength(body,'utf8') > 32768) throw new Error('合格证查询条件超出长度限制。');
    for (let attempt=0; attempt<2; attempt++) {
      const token = await getToken(), time = String(Math.floor(Date.now()/1000));
      const result = await requestJson(readEndpoint, 'POST', { 'Content-Type':'application/json; charset=utf-8', Accept:'application/json',
        AppKey:key, ESServer_access_token:token, Timestamp:time, Sign:md5(key+secret+token+time) }, body, maxResponseBytes);
      if (result?.errcode === 0) return result;
      if (attempt !== 0 || result?.errcode !== 105) break;
      if (cached?.value === token) cached = undefined;
    }
    throw new Error('勤哲开放接口未能读回原表，未取得证书图像。');
  }
  return { async read(certificate) {
    if (!certificate || certificate.templateId !== '10.1' || !/^SC\d{1,126}$/.test(certificate.part ?? '') ||
        ![certificate.rcId,certificate.component,certificate.quality].every(s => typeof s === 'string' && s.length > 0 && s.length <= 4000)) {
      throw new Error('合格证的模板、实例或目标字段不完整。');
    }
    const criteria = { rtName: template,
      cond: [['零件编号',certificate.part],['制造大纲编号',certificate.component]]
        .map(([fldName,value]) => ({dtName:header,fldName,value,op:'='})) };
    // rcId is returned as record metadata. It need not be a filterable business field.
    const {position:pageNo, total} = await locateInstance(query, criteria, certificate.rcId);
    const page = await query({...criteria, outerFields: fields.map(names => names.join('.')).join(','), pageSize: 1, pageNo});
    if (page.pageNo !== pageNo || page.total !== total || !Array.isArray(page.records) ||
        page.records.length !== 1 || page.records[0]?.rcId !== certificate.rcId) {
      throw new Error('取图时勤哲返回的实例或结果范围已变化，未取得证书图像。');
    }
    return readRecord(page.records[0], certificate);
  } };
}
