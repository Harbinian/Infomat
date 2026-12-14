const express = require('express');
const multer = require('multer');
const {requireAuth} = require('../auth');
const { readEnterpriseAccess } = require('../enterpriseIdentity');
const { editionPool, transaction, listEditions, readEdition, problem } = require('../enterpriseEditions');
const { stockSetup,searchStocks,preview,confirm,mappings,mappings333,registerMapping,listRules,recordRule } = require('../enterpriseEditionsInventory');
const { exportSpreadsheet } = require('../publicationSpreadsheet');
const {fileSetup,fileCategory,previewFile,confirmFile} = require('../enterpriseEditionsFiles');
const {currentEmployees} = require('../enterpriseEditionsSync');
const upload = multer({storage:multer.memoryStorage(),limits:{files:1,fileSize:5*1024*1024,fields:5,fieldSize:1024}});

function createEditionRouter({pool, env=process.env, access=readEnterpriseAccess, authenticate=requireAuth} = {}) {
  const router = express.Router();
  router.use((_req,res,next) => {res.set('Cache-Control','no-store'); next();});
  router.use(authenticate);
  const handle = (work, send=(res,value) => res.json(value)) => async (req,res,next) => {
    try {
      const result = await transaction(pool || editionPool(), async db => {
        const actor = await access(db,req.session,{lock:true,env});
        return work(db,actor,req);
      });
      await send(res,result);
    } catch (err) {
      if (res.headersSent) return next(err);
      const known = Number.isInteger(err.statusCode) && err.statusCode >= 400 && err.statusCode < 600;
      const pending = err.code === 'ER_NO_SUCH_TABLE';
      res.status(known ? err.statusCode : pending ? 503 : 500).json({
        code:known ? err.code : pending ? 'EDITION_SCHEMA_PENDING' : 'EDITION_FAILED',
        error:known ? err.message : pending ? '主数据发放存储尚未准备就绪' : '主数据操作暂时无法完成'
      });
    }
  };
  router.get('/files/setup',handle((db,actor) => fileSetup(db,actor)));
  // Check the category before buffering an upload. Recheck inside the publication transaction
  // after upload so changed account or publisher settings take effect.
  const verifyPublisher = (req,res,next) => handle((db,actor) => fileCategory(db,actor,req.params.key),() => next())(req,res,next);
  const collectFile = (req,res,next) => upload.single('file')(req,res,err => {
    if (err) return res.status(422).json({code:'FILE_UPLOAD_INVALID',error:'请上传一份不超过 5 MB 的 Excel 或 UTF-8 CSV 文件'});
    next();
  });
  router.post('/files/:key/preview',verifyPublisher,collectFile,handle((db,actor,req) => previewFile(db,actor,req.params.key,req.file,req.body || {})));
  router.post('/files/:key/confirm',verifyPublisher,collectFile,handle((db,actor,req) => confirmFile(db,actor,req.params.key,req.file,req.body || {})));
  router.get('/inventory/setup',handle((db,actor) => stockSetup(db,actor,env)));
  router.get('/inventory/rules',handle((db,actor) => listRules(db,actor,env)));
  router.post('/inventory/rules',handle((db,actor,req) => recordRule(db,actor,env,req.body || {})));
  router.get('/inventory/search',handle((db,actor,req) => searchStocks(db,actor,env,req.query.q)));
  router.post('/inventory/preview',handle((db,actor,req) => preview(db,actor,req.body || {})));
  router.post('/inventory/confirm',handle((db,actor,req) => confirm(db,actor,req.body || {})));
  router.get('/inventory/:code/mappings',handle((db,actor,req) => mappings(db,actor,env,req.params.code)));
  router.get('/inventory/:code/mappings/333',handle((db,actor,req) => mappings333(db,actor,env,req.params.code)));
  router.post('/inventory/:code/mappings',handle((db,actor,req) => registerMapping(db,actor,env,req.params.code,req.body || {})));
  router.get('/',handle((db,actor,req) => listEditions(db,actor.categoryGrants,req.query.category)));
  const download = load => handle(async (db,actor,req) => {
    const edition = await load(db,actor,req);
    const format = req.query.format || 'xlsx';
    if (!['xlsx','json'].includes(format)) throw problem(422,'EDITION_FORMAT_INVALID','请选择 Excel 或 JSON 下载');
    return {edition,format};
  }, async (res,{edition,format}) => {
    res.attachment((edition.id ? edition.category + '-' + edition.id : 'employees-current') + '.' + format);
    if (format === 'json') res.json(edition);
    else res.send(Buffer.from(await exportSpreadsheet(edition,{textHeaders:edition.headers})));
  });
  router.get('/employees/current/download',download((db,actor) => currentEmployees(db,actor.categoryGrants)));
  router.get('/:id/download',download((db,actor,req) => readEdition(db,actor.categoryGrants,req.params.id)));
  router.get('/:id',handle((db,actor,req) => readEdition(db,actor.categoryGrants,req.params.id)));
  return router;
}
const router = createEditionRouter();
router.createEditionRouter = createEditionRouter;
module.exports = router;
