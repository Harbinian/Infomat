const { createRequire } = require('node:module');
const { join } = require('node:path');
const { createHash, createHmac, randomUUID, timingSafeEqual } = require('node:crypto');
const requireMdm = createRequire(join(__dirname,'../mdm-platform/package.json'));
const multer = requireMdm('multer');
const { failure, publicationFields, parseSpreadsheet, suggestedMapping, normalizePublication, exportSpreadsheet, spreadsheetOriginalName } = require('../mdm-platform/server/publicationSpreadsheet');
const { makePublicationRepository, directoryChangeReason } = require('../mdm-platform/server/publicationRepository');
const { transferFields, transferModes, normalizeTransferBatch, planTransferBatch } = require('./transfer-batch.cjs');

const upload = multer({ storage:multer.memoryStorage(), limits:{ fileSize:5*1024*1024, files:1, fields:8, fieldSize:32768 } }).single('file');
const prefix = '/api/directory/import';
const personnelOptions = {personnelDetails:true};
const transferBatch = {normalize:normalizeTransferBatch,plan:planTransferBatch};
const publicationOptions = {...personnelOptions,transferBatch};
const fieldsFor = kind => transferFields[kind] || publicationFields(kind,true);

function directoryKind(kind) {
  if (!['organization','roster'].includes(kind) && !transferModes.has(kind)) throw failure('请选择导入用途');
  return kind;
}

function file(req,res,next) {
  upload(req,res,err => {
    if (err || !req.file) return next(failure('请选择一份不超过 5 MB 的 Excel 或 CSV 文件','DIRECTORY_IMPORT_FILE_INVALID'));
    next();
  });
}

function jsonField(value, label) {
  let parsed;
  try { parsed = JSON.parse(value); } catch { throw failure(`${label}无法读取，请重新核对`); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw failure(`${label}无效，请重新核对`);
  return parsed;
}

async function workbook(req) {
  return parseSpreadsheet(req.file.buffer, req.file.originalname, req.body.sheetName || '', {discoverSheets:true});
}

async function preparedFile(req) {
  const kind = directoryKind(req.body.kind);
  const parsed = await workbook(req);
  if (!parsed.headers.length) throw failure('请选择要导入的工作表');
  const reason = directoryChangeReason(req.body.reason);
  const input = {...parsed,kind,title:req.body.title,sourceFileName:spreadsheetOriginalName(req.file.originalname),
    mapping:jsonField(req.body.mapping,'列对应关系')};
  const normalized = transferModes.has(kind) ? normalizeTransferBatch({...input,transfer_mode:kind})
    : normalizePublication(input,personnelOptions);
  return { normalized, reason, fileHash:createHash('sha256').update(req.file.buffer).digest('hex') };
}

function staleCheck() {
  const error = failure('文件、列对应关系、变更原因或核对结果已变化，请保留输入并重新核对','DIRECTORY_IMPORT_CHECK_CHANGED');
  error.statusCode=409;
  return error;
}

function registerBatchImport(app, { run, current, canMaintain, denied, readPrivate, authorizeDirectory, pool, secret }) {
  const {captureEmployeeChanges} = require('../mdm-platform/server/directoryEmployeeFeed');
  const publications = makePublicationRepository(pool, {authorizeDirectory,captureEmployeeChanges,...publicationOptions});
  const signature = (actor, prepared, checked) => createHmac('sha256',secret).update(JSON.stringify([
    actor.personId, actor.accountId, actor.authVersion, prepared.reason, prepared.fileHash, prepared.normalized.contentHash,
    checked.requestId, checked.expectedLatestId, checked.contentHash, checked.baseHash, checked.sourceHashVersion
  ])).digest();
  app.use(prefix, (req,res,next) => current(req).then(actor => {
    if (!canMaintain(actor)) throw denied();
    req.directoryActor=actor;
    next();
  }).catch(next));
  app.get(`${prefix}/template`, run(async (req,res) => {
    const kind = directoryKind(req.query.kind);
    await readPrivate(req.directoryActor, () => {});
    const headers = fieldsFor(kind).map(field => field.label);
    res.attachment(`directory-${kind}.xlsx`).send(Buffer.from(await exportSpreadsheet({headers,rows:[]},
      {textHeaders:['工号','OA号','调出部门编码','调入部门编码','生效日期']})));
  }));
  app.post(`${prefix}/parse`, file, run(async (req,res) => {
    const kind = directoryKind(req.body.kind);
    const parsed = await workbook(req);
    const fields=fieldsFor(kind);
    const suggested=transferModes.has(kind)
      ? Object.fromEntries(fields.flatMap(({key,label}) => {
        const header=parsed.headers.find(name=>name===label || name===key);
        return header ? [[key,header]] : [];
      }))
      : suggestedMapping(kind,parsed.headers,personnelOptions);
    res.json({headers:parsed.headers, sheets:parsed.sheets, sheetName:parsed.sheetName,
      rowCount:parsed.rows?.length ?? 0, sample:parsed.rows?.slice(0,5) ?? [],
      fields:fields.map(({key,label,required}) => ({key,label,required:Boolean(required)})),
      suggestedMapping:suggested});
  }));
  app.post(`${prefix}/preview`, file, run(async (req,res) => {
    const prepared = await preparedFile(req);
    const result = await readPrivate(req.directoryActor, db => makePublicationRepository(db,publicationOptions)
      .preview(prepared.normalized,undefined,{reason:prepared.reason}));
    const checked = {requestId:randomUUID(),expectedLatestId:result.expectedLatestId,
      contentHash:result.contentHash,baseHash:result.baseHash,sourceHashVersion:result.sourceHashVersion};
    const checkToken = signature(req.directoryActor,prepared,checked).toString('hex');
    res.json({summary:result.summary,changes:result.changes,errors:result.errors,checked,checkToken});
  }));
  app.post(`${prefix}/commit`, file, run(async (req,res) => {
    if (req.body.confirmed !== 'true') throw failure('请确认已核对文件和变更结果');
    const prepared = await preparedFile(req);
    const checked = jsonField(req.body.checked,'核对结果');
    if (!/^[a-f0-9]{64}$/.test(req.body.checkToken || '') ||
        !timingSafeEqual(Buffer.from(req.body.checkToken,'hex'),signature(req.directoryActor,prepared,checked))) throw staleCheck();
    const receipt = await publications.publish({ ...checked, content:prepared.normalized.content, reason:prepared.reason }, req.directoryActor);
    res.status(receipt.idempotent ? 200 : 201).json(receipt);
  }));
}

module.exports = { registerBatchImport };
