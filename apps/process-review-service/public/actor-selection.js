export function splitActorRole(value, roles) {
  const raw = String(value || '');
  const department = Object.keys(roles).sort((a, b) => b.length - a.length)
    .find(name => raw === name || raw.startsWith(name));
  if (!department) return { department: '', position: '', unresolved: raw };
  return { department, position: raw.slice(department.length).replace(/^[\s/／:：·-]+/, ''), unresolved: '' };
}

export function actorRoleValue(department, position) {
  return [department, position].filter(Boolean).join(' / ');
}

export function actorSelectionError(before, after, roles) {
  const value = after.current_actor_role || '';
  const changed = value !== (before.current_actor_role || '');
  const kind=after.walkthrough_actor_kind;
  const kindChanged=(kind||'')!==(before.walkthrough_actor_kind||'');
  if (kind==='process_control' && kindChanged && (after.countersign_all_required || after.countersign_target_departments?.length)) return '该步骤仍列有会签要求，请先核对会签主体。';
  if (kind==='process_control' && (changed || kindChanged) && value) return '流程控制无需办理人。请核对原办理角色后再保存。';
  if (kind==='documented_role') return !String(value).trim()&&(changed||kindChanged)?'请填写材料明确的办理角色。':'';
  if (kind==='process_control') return '';
  const fixed = !after.actor_assignment_mode || after.actor_assignment_mode === 'fixed_department';
  const becameFixed = fixed && before.actor_assignment_mode && before.actor_assignment_mode !== 'fixed_department';
  const company = after.actor_assignment_mode === 'company_wide';
  const becameCompany = company && before.actor_assignment_mode !== 'company_wide';
  if (!value || (!changed && !becameFixed && !becameCompany && !kindChanged)) return '';
  const actor = splitActorRole(value, roles);
  const catalogPosition = roles[actor.department]?.includes(actor.position);
  if (company) return catalogPosition ? '当前填写的是目录中的固定部门岗位。请改填虚拟角色，或清空后留待核对。' : '';
  if (!fixed) return '按规则确定执行主体时，请保留原办理角色或清空，具体安排填写在部门分配规则中。';
  if (!catalogPosition) {
    return '请先选择执行部门，再选择该部门的执行岗位。原有输入已保留。';
  }
  return '';
}
