import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, opendir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkCertificates } from '../certificate.mjs';

const scope = '本次勤哲原生导出快照';
const maxImageBytes = 8 * 1024 * 1024;

function localPath(input) {
  if (typeof input !== 'string' || !input.trim() || /[\x00-\x1f]/u.test(input) ||
      /^[\\/]{2}/u.test(input) || /(^|[\\/])\.\.([\\/]|$)/u.test(input) ||
      input.replace(/^[a-z]:[\\/]/iu, '').includes(':')) {
    throw new Error('请提供明确的本地路径，路径不能包含上级目录、网络地址或数据流。');
  }
  return path.resolve(input);
}

async function checkedPath(absolute, directory) {
  const root = path.parse(absolute).root;
  const segments = path.relative(root, absolute).split(path.sep).filter(Boolean);
  if (!segments.length) throw new Error('请选择具体的导出目录和定位文件。');
  let current = root;
  for (const [index, segment] of segments.entries()) {
    current = path.join(current, segment);
    const st = await lstat(current, { bigint:true });
    const needDirectory = directory || index < segments.length - 1;
    if (st.isSymbolicLink() || (needDirectory ? !st.isDirectory() : !st.isFile())) {
      throw new Error('目录、文件或其上级路径包含符号链接、目录联接或非普通对象。');
    }
    if (index === segments.length - 1) return st;
  }
}

async function readBounded(file, limit) {
  const previous = await checkedPath(file, false);
  if (previous.size < 1n || previous.size > BigInt(limit)) throw new Error('文件为空或超过允许的读取大小。');
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  const unchanged = s => s.isFile() && s.dev===previous.dev && s.ino===previous.ino &&
    s.size===previous.size && s.mtimeNs===previous.mtimeNs && s.ctimeNs===previous.ctimeNs && s.birthtimeNs===previous.birthtimeNs;
  try {
    if (!unchanged(await handle.stat({bigint:true}))) throw new Error('文件在打开时已变化，请重新导出。');
    const bytes = Buffer.alloc(Number(previous.size));
    let offset = 0;
    while (offset < bytes.length) {
      const {bytesRead} = await handle.read(bytes, offset, bytes.length-offset, offset);
      if (!bytesRead) throw new Error('文件在读取时已变化，请重新导出。');
      offset += bytesRead;
    }
    const stat=await handle.stat({bigint:true});
    if (!unchanged(stat) || !unchanged(await checkedPath(file,false))) {
      throw new Error('文件在读取时已变化，请重新导出。');
    }
    return {bytes,stat};
  } finally { await handle.close(); }
}

function parseLocatorFile(bytes) {
  let decoded;
  try { decoded=new TextDecoder('utf-8',{fatal:true}).decode(bytes); }
  catch { throw new Error('单证 SQL 定位文件必须为 UTF-8 编码。'); }
  const lines = decoded.split(/\r?\n/u).filter(line=>line.trim());
  if (lines.length !== 1) throw new Error('定位文件必须恰好包含一条单证 SQL 记录。');
  let row;
  try { row = JSON.parse(lines[0]); } catch { throw new Error('单证 SQL 定位文件不是有效 JSONL。'); }
  if (!row || Array.isArray(row) || typeof row!=='object' ||
      Object.values(row).some(value=>value!==null && typeof value==='object')) {
    throw new Error('定位记录应为单条 SQL 行的字段值。');
  }
  // SQL exports have one flat property per column. JSON.parse alone accepts duplicate names.
  const labels=new Set();
  for (const token of lines[0].matchAll(/("(?:\\.|[^"\\])*")\s*(:)?/gu)) {
    if (!token[2]) continue;
    const key=JSON.parse(token[1]);
    if (labels.has(key)) throw new Error('单证 SQL 定位记录存在重复的字段名。');
    labels.add(key);
  }
  return row;
}

function locator(row) {
  const text = value => typeof value==='string' && value.trim().length>0 && value.length<=4000 &&
    !/[\x00-\x1f\x7f]/u.test(value);
  if (!row || typeof row!=='object' || typeof row.instance!=='string' || !/^rc[0-9]{1,64}$/iu.test(row.instance) ||
      typeof row.part!=='string' || !/^SC[0-9]{1,126}$/u.test(row.part) ||
      !text(row.component) || !text(row.quality) || !text(row.traceQuality) ||
      row.quality !== row.traceQuality || !['4066',4066].includes(row.fieldId)) {
    throw new Error('单证定位缺少有效实例、零件、大纲或质量编号，或首页与追溯页质量编号不一致。');
  }
  const nativeName = (name,idField) => {
    const match = typeof name==='string' && /^P_([Rr][Cc][0-9]{1,64})_(P[0-9]{1,64})\.png$/u.exec(name);
    if (!match || match[1]!==row.instance) throw new Error('图片存储名未绑定此表单实例或不是预期的 PNG 文件名。');
    if (Object.hasOwn(row,idField) && row[idField]!==match[2]) throw new Error('SQL 图片编号与同一字段的存储文件名不一致。');
    return match[2]+'.png';
  };
  const right = nativeName(row.storedFileName,'qualityPictureId');
  const left = Object.hasOwn(row,'ordinaryFileName') || Object.hasOwn(row,'ordinaryPictureId')
    ? nativeName(row.ordinaryFileName,'ordinaryPictureId') : null;
  if (right===left) throw new Error('普通码和组合码不能定位到同一图片。');
  return {row,right,left};
}

function sha256(bytes) { return createHash('sha256').update(bytes).digest('hex'); }

function observedWrittenAt(stat) {
  const times=[stat.mtime?.getTime()];
  // Some filesystems report zero when the creation time is unavailable.
  if (stat.birthtimeNs!==0n) times.push(stat.birthtime?.getTime());
  const latest=Math.max(...times.filter(Number.isFinite));
  if (!Number.isFinite(latest)) throw new Error('无法确认导出图片的创建或修改时间。');
  return new Date(latest).toISOString();
}

export async function checkCertificateExport(exportDirectory, locatorFile) {
  const directory = localPath(exportDirectory);
  const locatorPath = localPath(locatorFile);
  if (path.extname(locatorPath).toLowerCase()!=='.jsonl') throw new Error('请选择单证 SQL 定位 JSONL 文件。');
  const row = parseLocatorFile((await readBounded(locatorPath,64*1024)).bytes);
  return checkLocatedCertificateExport(directory,row);
}

export async function validateExportDirectory(exportDirectory) {
  const directory=localPath(exportDirectory);
  await checkedPath(directory,true);
  return directory;
}

export async function checkLocatedCertificateExport(exportDirectory, record, {captureImages} = {}) {
  const directory = localPath(exportDirectory);
  const {row,right,left} = locator(record);
  const original = await checkedPath(directory,true);
  const names = [right,left].filter(Boolean);
  const matches = new Map();
  let count=0;
  for await (const entry of await opendir(directory)) {
    if (++count>4096) throw new Error('所选目录项目过多，请直接指定本次单证导出图片所在目录。');
    const key = names.find(name=>name.toLowerCase()===entry.name.toLowerCase());
    if (!key) continue;
    if (matches.has(key)) throw new Error('同一图片名命中多个导出文件。');
    matches.set(key,entry.name);
  }
  if (matches.size!==names.length) throw new Error('此导出目录缺少 SQL 定位记录指定的图片。');
  const files = await Promise.all(names.map(name=>readBounded(path.join(directory,matches.get(name)),maxImageBytes)));
  const again=await checkedPath(directory,true);
  if (again.dev!==original.dev || again.ino!==original.ino || again.mtimeNs!==original.mtimeNs) {
    throw new Error('导出目录在核对时发生变化，请重试。');
  }
  const [image,leftImage]=files.map(f=>f.bytes);
  const certificate={id:row.instance,rcId:row.instance,part:row.part,component:row.component,quality:row.quality};
  const reader={read:async()=>({rcId:row.instance,part:row.part,image,leftImage})};
  const [result] = await checkCertificates([certificate],reader,row.quality);
  const message = result.read
    ? result.verified ? '本次导出的组合码质量编号与核对值一致。' : '本次导出的组合码质量编号与核对值不一致。'
    : result.message;
  const images=files.map(({bytes,stat},i)=>({role:i===0?'合格证组合码':'普通零件码', fileName:matches.get(names[i]),
    sha256:sha256(bytes), observedWrittenAt:observedWrittenAt(stat)}));
  if (result.verified && captureImages) captureImages(files.map(file=>file.bytes));
  return {scope, verified:result.verified, instance:row.instance, part:row.part, ordinaryPart:left && result.read ? row.part : null, component:row.component,
    expectedQuality:row.quality, observedQuality:result.quality ?? null,
    images,
    message, operationStatusUpdated:false};
}

if (process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const args=process.argv.slice(2);
  try {
    if (args.length!==2) throw new Error('用法：node scripts/check-certificate-export.mjs <含PNG的导出目录> <单证定位.jsonl>');
    const result=await checkCertificateExport(...args);
    console.log(JSON.stringify(result,null,2));
    if (!result.verified) process.exitCode=1;
  } catch (error) {
    const message=error?.code?'无法安全读取指定的本地文件或目录。':error.message;
    console.log(JSON.stringify({scope, verified:false, message, operationStatusUpdated:false},null,2));
    process.exitCode=args.length===2?1:2;
  }
}
