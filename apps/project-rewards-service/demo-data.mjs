import { describeWbs } from './wbs-references.mjs';

export const milestoneBudgetFen = 3_000_000;

export const milestones = [
  { id: 'blueprint', name: '流程联合评审与总体方案确认', wbs: '1.3.7、1.3.5、1.3.6', condition: '联合评审结果发布，总体蓝图与资源、付款及验收安排完成评审。' },
  { id: 'master-data', name: '主数据联调基线冻结', wbs: '3.10.6、3.10.8', condition: '主数据V1.1联调版冻结，完成变更、标准和数据责任核对。' },
  { id: 'delivery', name: '分系统交付验收', wbs: '4.8.4、5.9.1、6.6.2、7.4.4、8.16.6、8.18.8', condition: '各系统、平台及基础设施通过相应交付验收。' },
  { id: 'handover', name: '全系统联调与内部独立接管', wbs: '9.2.6、9.5.5、9.5.6、9.5.7、9.5.8', condition: '全系统集成联调完成，四个系统签署内部独立接管结论。' },
  { id: 'acceptance', name: '三条主链签认与总体验收', wbs: '9.3.7、9.4.3、10.3.4、10.3.3', condition: '三条主链通过并签认，恢复演练达到批准目标，内部独立接管通过，重大风险全部关闭。满月复盘和治理验收材料归档。' }
].map(milestone => ({ ...milestone, wbsDisplay: describeWbs(milestone.wbs) }));

export const roleLabels = {
  process: '流程与业务核验',
  data: '数据治理',
  system: '系统交付',
  handover: '运行接管',
  pmo: 'PMO协调'
};

// These identities and assignments are synthetic and scoped to the loopback preview.
export const demoAccounts = [
  { id: 'demo-pmo', label: 'PMO演练账号', personId: 'demo-01', capability: 'transfer' },
  { id: 'demo-member', label: '参与人员演练账号', personId: 'demo-02', capability: 'personal' },
  { id: 'demo-settlement', label: '结算经办演练账号', personId: 'demo-27', capability: 'settlement' },
  { id: 'demo-evidence', label: '成果提交演练账号', personId: 'demo-28', capability: 'evidence' },
  { id: 'demo-business-review', label: '业务核验演练账号', personId: 'demo-29', capability: 'business' },
  { id: 'demo-technical-review', label: '技术核验演练账号', personId: 'demo-30', capability: 'technical' },
  { id: 'demo-approver', label: '结果审批演练账号', personId: 'demo-31', capability: 'approval' }
];

const standardRoles = ['process', 'data', 'system', 'handover'];
export const demoPeople = Array.from({ length: 31 }, (_, index) => {
  const number = index + 1;
  const label = String(number).padStart(2, '0');
  return {
    id: `demo-${label}`,
    name: `演练人员${label}`,
    leadership: number === 27,
    roles: number === 1 ? ['pmo', 'data'] : number === 26 || number > 27 ? [] : [standardRoles[index % 4]]
  };
});
