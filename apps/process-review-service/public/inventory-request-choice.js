// The selected value belongs to this walkthrough. The material version defines the routes.
let currentKey;
let selected = '';

export function mountRequestChoice(panel, doc, view, userId) {
  const key = JSON.stringify([userId, view.batchId, view.materialId]);
  if (currentKey !== key) {
    currentKey = key;
    selected = '';
  }
  if (view.detailTab !== 'node' || view.selectedRelation) return;
  const material = doc?.migration?.reference_materials?.find(m => m.material_ref === 'inv_mat_request_choice');
  if (!material) return;
  let contract;
  try { contract = JSON.parse(material.readable_text); } catch { return; }
  if (contract?.process_ref !== doc.process?.process_ref || !Array.isArray(contract.options) || !contract.exits) return;
  const nodes = new Map(doc.behaviors.map(n => [n.behavior_ref, n]));
  const ref = view.selectedNode?.behavior_ref;
  const entry = nodes.get(contract.entry_behavior_ref);
  const atEntry = !ref || ref === contract.entry_behavior_ref;
  const option = value => contract.options.find(o => o.value === value);
  const route = value => contract.exits[option(value)?.relation_ref];
  if (!entry || (!atEntry && ref !== contract.decision_behavior_ref && ref !== route(selected)?.next_behavior_ref)) return;
  const section = document.createElement('section');
  section.className = 'inventory-request-choice';
  section.setAttribute('aria-label', '办理事项走查');
  const output = document.createElement('output');
  output.setAttribute('aria-live', 'polite');
  function display() {
    output.replaceChildren();
    const exit = route(selected);
    if (!exit) {
      if (!atEntry) output.textContent = '系统读取申请人在入口登记的办理事项。';
      return;
    }
    const next = nodes.get(exit.next_behavior_ref)?.behavior_name;
    const lines = [];
    if (!atEntry) lines.push('入口已选　' + selected);
    if (exit.target_process_ref) {
      lines.push('跳出　' + next, '跳入　' + exit.target_process_name + ' · ' + exit.entry_behavior_name);
    } else {
      lines.push('下一步　' + next);
    }
    lines.push(exit.receiver + '　' + exit.task);
    for (const line of lines) {
      const row = document.createElement('div');
      row.textContent = line;
      output.append(row);
    }
  }
  if (atEntry) {
    const label = document.createElement('label');
    label.textContent = ref ? '本次办理事项（走查）' : entry.behavior_name + '（走查）';
    const select = document.createElement('select');
    select.setAttribute('aria-label', '本次办理事项（走查）');
    select.add(new Option('请选择一项', ''));
    for (const o of contract.options) select.add(new Option(o.value, o.value));
    select.value = selected;
    select.addEventListener('change', () => { selected = select.value; display(); });
    label.append(select);
    section.append(label);
  }
  section.append(output);
  display();
  const guidance = panel.querySelector('.inventory-step-guidance');
  if (guidance) guidance.append(section);
  else panel.prepend(section);
}
