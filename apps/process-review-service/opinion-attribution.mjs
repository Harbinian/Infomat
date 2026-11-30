import { ReviewError } from './domain.mjs';

const fail = (message, code = 'VALIDATION', status = 400) => { throw new ReviewError(message, code, status); };

// Attribution describes the source of an opinion; it never grants actor capabilities.
export function opinionAttribution(payload, actor, departments, existing) {
  for (const field of ['authorId', 'recordedById', 'recordedBy', 'attribution', 'originalEntry', 'history']) {
    if (Object.hasOwn(payload, field)) fail('录入人、原始记录和历史由服务端记录，不能自行指定');
  }
  if (payload.entryMode === undefined && existing) {
    if (payload.proposerDepartment !== undefined || payload.proposerPerson !== undefined) fail('修改提出方时须明确选择录入方式');
    return existing.attribution;
  }
  const mode = payload.entryMode ?? 'self';
  if (mode === 'legacy_unrecorded' && existing && !existing.attribution) {
    if (payload.proposerDepartment || payload.proposerPerson) fail('补记提出方时须明确选择录入方式');
    return undefined;
  }
  if (!['self', 'pmo_recorded'].includes(mode)) fail('录入方式无效');
  const previous = existing?.attribution;
  const recordedBy = previous?.recordedBy ?? { id: actor.id, name: actor.name, department: actor.department };
  const proposer = { ...previous?.proposer };
  if (mode === 'pmo_recorded') {
    if (!actor.roles.includes('pmo')) fail('只有PMO可以代录意见', 'FORBIDDEN', 403);
    const department = payload.proposerDepartment;
    const unchangedSource = previous?.mode === mode && department === proposer.department;
    if (Object.hasOwn(payload, 'proposerPerson') && (!unchangedSource || payload.proposerPerson !== proposer.name || !Object.hasOwn(proposer, 'name'))) {
      fail('请刷新页面，使用部门选项代录意见');
    }
    // A legacy source can be retained verbatim when correcting the opinion body.
    if (unchangedSource) return previous;
    if (!departments.includes(department)) fail('请从部门清单选择意见提出部门');
    delete proposer.name;
    return { ...previous, version: 2, mode, recordedBy, proposer: { ...proposer, department } };
  }
  if (payload.proposerDepartment || payload.proposerPerson) fail('本人意见的提出方由当前演练身份确定');
  return { ...previous, version: 1, mode, recordedBy, proposer: { ...proposer, department: actor.department, name: actor.name } };
}

export function validateOpinionAttributions(state) {
  const validText = value => typeof value === 'string' && value.trim().length > 0;
  for (const opinion of state.opinions) {
    const a = opinion.attribution;
    if (a === undefined) continue;
    if (!a || !['self', 'pmo_recorded'].includes(a.mode) ||
      a.recordedBy?.id !== opinion.authorId || !validText(a.recordedBy?.name) ||
      !validText(a.recordedBy?.department) || !validText(a.proposer?.department)) {
      fail('意见归属格式不受支持，已停止写入并保留原数据', 'INVALID_STORAGE', 500);
    }
    const named = a.version === 1 && validText(a.proposer.name);
    const departmentOnly = a.version === 2 && a.mode === 'pmo_recorded' && !Object.hasOwn(a.proposer, 'name');
    if (!named && !departmentOnly) fail('意见归属格式不受支持，已停止写入并保留原数据', 'INVALID_STORAGE', 500);
  }
}
