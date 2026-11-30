import { describeWbs } from './wbs-references.mjs';

const dimensions = [
  { id: 'quality', label: '交付质量与准确性', weight: 35, verifier: 'business' },
  { id: 'timeliness', label: '节点履约', weight: 20, verifier: 'business' },
  { id: 'effect', label: '落地效果', weight: 20, verifier: 'technical' },
  { id: 'coordination', label: '协同与资源履责', weight: 15, verifier: 'business' },
  { id: 'handover', label: '证据与成果移交', weight: 10, verifier: 'technical' }
];

function buildCard(checks) {
  return dimensions.map(dimension => ({ ...dimension, ...checks[dimension.id], wbsDisplay: describeWbs(checks[dimension.id].wbs) }));
}

export const evaluationCards = {
  blueprint: buildCard({
    quality: { wbs: '1.3.7', item: '联合评审结果发布', criterion: '发布记录、评审结论和确认范围一致。' },
    timeliness: { wbs: '1.3.5', item: '蓝图评审节点履约', criterion: '评审纪要标明计划与实际时间，并保留确认记录。' },
    effect: { wbs: '1.3.5', item: '确认的蓝图内容可供实施准备引用', criterion: '总体蓝图的系统边界和确认版本可追溯。' },
    coordination: { wbs: '1.3.6', item: '资源承诺和部门交接核对', criterion: '交接记录能追溯到成果承担角色与部门确认。' },
    handover: { wbs: '1.3.6', item: '实施评审成果归档', criterion: '版本、签认记录及实施准备材料均可定位。' }
  }),
  'master-data': buildCard({
    quality: { wbs: '3.10.8', item: '主数据V1.1联调版冻结核验',
      criterion: '核对V1.1冻结记录、批准版本、标准清单及对应数据责任，确认四者一致。' },
    timeliness: { wbs: '3.10.6、3.10.8', item: '开发版与联调版冻结节点核对',
      criterion: '分别核对V1.0和V1.1的计划、实际冻结时间及获批的节点变更。' },
    effect: { wbs: '3.10.8', item: '联调基线可引用性核验',
      criterion: '联调所用主数据标准及责任记录可追溯至V1.1冻结版。' },
    coordination: { wbs: '3.10.6、3.10.7、3.10.8', item: '技术交底与版本变更确认',
      criterion: 'V1.0书面技术交底可核验，开发版至联调版的变更及受影响责任已确认。' },
    handover: { wbs: '3.10.6、3.10.8', item: '冻结版本和变更材料归档',
      criterion: '开发版、联调版、冻结批准、标准和数据责任可按对应版本查阅。' }
  }),
  delivery: buildCard({
    quality: { wbs: '4.8.4、5.9.1、6.6.2、7.4.4、8.16.6、8.18.8', item: '六项分系统和配套交付验收',
      criterion: '逐项核对MDM、基础设施与灾备、PLM、ERP/OA、低代码平台和MES的验收通过记录。' },
    timeliness: { wbs: '4.8.4、5.9.1、6.6.2、7.4.4、8.16.6、8.18.8', item: '分系统交付与整改节点核对',
      criterion: '六项交付的计划、实际验收和整改复验日期均可核对，变更有获批记录。' },
    effect: { wbs: '4.8.4、5.9.1、6.6.2、7.4.4、8.16.6、8.18.8', item: '业务适用与技术测试核验',
      criterion: '业务场景确认、相应技术测试和整改复验结果可对应到各项交付及验收结论。' },
    coordination: { wbs: '4.8.4、6.6.2、7.4.4、8.16.6、8.18.8', item: '分系统交付与业务确认衔接',
      criterion: '业务确认、技术验证和问题整改的承担角色清楚，共享问题可查阅处理记录。' },
    handover: { wbs: '4.8.4、5.9.1、6.6.2、7.4.4、8.16.6、8.18.8', item: '分系统验收材料归档',
      criterion: '各项验收、测试与整改记录按交付对象归档，引用与批准结论对应。' }
  }),
  handover: buildCard({
    quality: { wbs: '9.2.6、9.5.5、9.5.6、9.5.7、9.5.8', item: '全系统联调与四系统接管签署',
      criterion: '核对全系统集成联调完成记录，以及PLM、MES、U8 ERP、OA各自的独立接管签署结论。' },
    timeliness: { wbs: '9.2.6、9.5.5、9.5.6、9.5.7、9.5.8', item: '联调、整改与接管节点核对',
      criterion: '联调和各系统接管的计划、实际时间及批准的调整均可核对。' },
    effect: { wbs: '9.5.5、9.5.6、9.5.7、9.5.8', item: '内部人员的独立运维实操核验',
      criterion: '核对PLM实操、MES现场支持、U8 ERP权限与数据核对、OA待办和配置维护的实操记录。' },
    coordination: { wbs: '9.2.6、9.5.5、9.5.6、9.5.7、9.5.8', item: '跨系统问题与运行主备交接',
      criterion: '联调问题的历史及处置结论清楚，四个系统的运行责任、主备和权限交接有确认记录。' },
    handover: { wbs: '9.5.5、9.5.6、9.5.7、9.5.8', item: '权限、运维资料和接管记录归档',
      criterion: '各系统的资料、权限、主备、实操和接管结论可逐项追溯。' }
  }),
  acceptance: buildCard({
    quality: { wbs: '9.3.7、10.3.3', item: '三条主链与总体验收条件核验',
      criterion: '三条主链真实样本均通过并签认，备份恢复达到批准目标，内部独立接管通过，重大风险全部关闭。' },
    timeliness: { wbs: '9.3.7、9.4.3、10.3.4、10.3.3', item: '取证、复盘与总体验收节点核对',
      criterion: '主链签认、满月复盘签认、治理验收和项目总验收的计划、实际时点及获批调整可核对。' },
    effect: { wbs: '9.3.7、9.4.3、10.3.4', item: '真实运行效果及常态化治理核验',
      criterion: '三条主链的真实运行样本、满月复盘结论和常态化治理验收证据可相互追溯。' },
    coordination: { wbs: '9.3.7、10.3.4、10.3.3', item: '分链取证和验收签认汇总',
      criterion: '各业务环节及技术核对责任可查，第三链的汇总证据可追溯至各环节记录和公司内部签署。' },
    handover: { wbs: '9.4.3、10.3.4、10.3.3', item: '总体验收、复盘与治理成果归档',
      criterion: '总体验收结论、满月复盘签认资料、治理验收记录和四项通过条件的证据留存完整。' }
  })
};
