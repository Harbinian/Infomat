// Read the selected material version, including its department split at the third level.
let selection = {};

export function mountInventoryOwners(panel, doc, view) {
  const item = doc?.migration?.reference_materials?.find(row => row.material_ref === 'inv_mat_category_owners');
  if (!item) return;
  if (view.detailTab !== 'data' && (view.detailTab !== 'node' || view.selectedRelation ||
      (view.selectedNode && !['inv_b_selectRequest','inv_b_submit','inv_b_classCheck','inv_b_assessClass','inv_b_investigate'].includes(view.selectedNode.behavior_ref)))) return;

  let categories;
  try { categories = JSON.parse(item.readable_text).categories; } catch { return; }
  if (!Array.isArray(categories) || !categories.length ||
      !categories.every(c => c && typeof c.level_one_name === 'string' && Array.isArray(c.level_two) &&
        c.level_two.every(s => s && typeof (s.level_two_name || s.name_from) === 'string'))) return;
  if (selection.material !== view.materialId) selection = {material:view.materialId, first:'', second:''};

  const section = document.createElement('section');
  section.className = 'owner-lookup';
  section.setAttribute('aria-label','存货分类责任部门查询');
  const title = document.createElement('h3');
  title.textContent = '按存货分类查责任部门';
  section.append(title);
  function picker(caption) {
    const label = document.createElement('label'), select = document.createElement('select');
    label.append(caption,select);
    section.append(label);
    return select;
  }
  function choices(select, values, prompt, value) {
    select.replaceChildren(new Option(prompt,''));
    for (const name of values) select.add(new Option(name,name));
    select.value = values.includes(value) ? value : '';
  }
  const first = picker('一级分类'), second = picker('二级分类');
  const output = document.createElement('div');
  output.className = 'owner-result';
  output.setAttribute('role','status');
  section.append(output);
  const secondName = row => row.level_two_name || row.name_from;
  function result() {
    output.replaceChildren();
    const c = categories.find(c => c.level_one_name === first.value);
    const row = c?.level_two.find(s => secondName(s) === second.value);
    if (!row) return;
    const append = (tag, message) => {
      const element = document.createElement(tag);
      element.textContent = message;
      output.append(element);
    };
    if (row.owner_by_level_three) {
      append('strong','按三级分类确定责任部门');
      for (const [name,owner] of Object.entries(row.owner_by_level_three)) append('p',name + ' → ' + owner);
    } else if (row.owner_department) {
      append('strong','责任部门　' + row.owner_department);
      if (row.level_three_names?.length) append('p',row.level_three_names.join('、'));
    }
    if (row.instruction) append('p',row.instruction);
  }
  function fillSecond() {
    const row = categories.find(c => c.level_one_name === first.value);
    choices(second,(row?.level_two || []).map(secondName),row ? '请选择二级分类' : '请先选择一级分类',selection.second);
    second.disabled = !row;
    result();
  }
  choices(first,categories.map(c => c.level_one_name),'请选择一级分类',selection.first);
  fillSecond();
  first.addEventListener('change',() => {
    selection.first = first.value;
    selection.second = '';
    fillSecond();
  });
  second.addEventListener('change',() => { selection.second = second.value; result(); });
  const guidance = panel.querySelector('.inventory-step-guidance');
  if (guidance) guidance.after(section);
  else panel.prepend(section);
}
