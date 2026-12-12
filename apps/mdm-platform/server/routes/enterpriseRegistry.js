const express = require('express');
const multer = require('multer');
const { requireAuth } = require('../auth');
const { LIMITS } = require('../masterDataTemplate');
const { createRegisteredPool } = require('../mysqlPoolRegistry');
const { registryRepository, prepareWorkbook, problem } = require('../enterpriseRegistry');

const router = express.Router();
let repository;
function repo() {
  return repository ||= registryRepository(createRegisteredPool(process.env,'enterpriseRegistry'));
}
function handle(action) {
  return async (req,res,next) => {
    try { res.json(await action(req)); }
    catch (err) {
      if (err.code?.startsWith('LIMIT_')) return res.status(413).json({code:'REGISTRY_UPLOAD_LIMIT',error:'文件或上传表单超出限制。'});
      if (err.statusCode && /^(REGISTRY_|TEMPLATE_|ENTERPRISE_|PUBLICATION_INPUT_INVALID|MYSQL_COMMIT_UNKNOWN)/.test(err.code || '')) {
        return res.status(err.statusCode).json({code:err.code,error:err.message});
      }
      next(err);
    }
  };
}
router.use((req,res,next) => { res.set('Cache-Control','no-store'); next(); },requireAuth);
router.get('/',handle(req => repo().list(req.session)));
for (const kind of ['objects','standards','issues','usages']) {
  router.post('/'+kind,handle(req => repo().add(req.session,kind,req.body || {})));
}
router.post('/objects/:id/decision',handle(req => repo().decide(req.session,req.params.id,req.body || {})));
router.patch('/issues/:id',handle(req => repo().reviseIssue(req.session,req.params.id,req.body || {})));
router.get('/history/:id',handle(req => repo().history(req.session,req.params.id)));
router.get('/import/template.xlsx',async (req,res,next) => {
  try {
    await repo().checkRecorder(req.session);
    res.attachment('企业主数据对象盘点.xlsx').send(await require('../enterpriseInventoryWorkbook').emptyWorkbook());
  } catch (err) {
    if (err.statusCode === 403) return res.status(403).json({code:err.code,error:err.message});
    next(err);
  }
});

const upload = multer({storage:multer.memoryStorage(),
  limits:{fileSize:LIMITS.bytes,files:1,fields:1,fieldSize:128,parts:3}}).single('file');
for (const step of ['preview','confirm']) {
  router.post('/import/'+step,handle(async req => {
    await repo().checkRecorder(req.session);
    await new Promise((resolve,reject) => upload(req,req.res,err => err ? reject(err) : resolve()));
    if (!req.file) throw problem(422,'REGISTRY_UPLOAD_REQUIRED','请选择主数据盘点工作簿。');
    const prepared = await prepareWorkbook(req.file,req.session);
    if (step === 'preview') {
      const {digest,issues,canImport} = prepared;
      return {digest,issues,canImport,objects:prepared.objects.map(({name,meaning,source,owner,fields,usage,consumer}) => ({name,meaning,source,owner,fields,usage,consumer}))};
    }
    if (!prepared.canImport || req.body?.digest !== prepared.digest) throw problem(409,'REGISTRY_PREVIEW_CHANGED','请核对当前文件的预览及校验结果。');
    return repo().confirmImport(req.session,prepared);
  }));
}
module.exports = router;
