// The same visible nodes and edges drive drawing, hit testing and the two indexes.
const systemControls = get('[data-systems]');
systemControls.setAttribute('role', 'group');
systemControls.setAttribute('aria-label', '显示系统层');
for (const system of sourceData.systems) {
  const label = elem('label');
  const input = elem('input');
  input.type = 'checkbox';
  input.checked = true;
  input.value = system;
  label.style.setProperty('--tint', tint(system));
  label.append(input, document.createTextNode(system));
  systemControls.append(label);
}
systemControls.addEventListener('change', () => {
  const systems = [...systemControls.querySelectorAll('input:checked')].map(input => input.value);
  const nodes = sourceData.nodes.filter(item => systems.includes(item.sys));
  node = new Map(nodes.map(item => [item.id, item]));
  const edges = sourceData.edges.filter(item => node.has(item.s) && node.has(item.t));
  edge = new Map(edges.map(item => [item.id, item]));
  data = {...sourceData, systems, nodes, edges};

  const counts = [nodes.length, edges.length, nodes.reduce((count, item) => count+item.f.length, 0)];
  get('.figures').querySelectorAll('strong').forEach((number, i) => { number.textContent = counts[i]; });
  get('[data-index="nodes"] span').textContent = nodes.length;
  get('[data-index="edges"] span').textContent = edges.length;
  get('[data-layer-empty]').hidden = systems.length > 0;
  get('#atlas-search-open').disabled = !systems.length;
  hover = '';
  if (state.key && !node.has(state.key) && !edge.has(state.key)) {
    index(state.tab);
    return;
  }

  neighbours = neighbours.filter(item => edge.has(item.id));
  const field = pane.querySelector('[data-atlas-field][aria-current="true"]')?.dataset.atlasField;
  const scroll = pane.scrollTop;
  renderPanel(field);
  if (field) pane.querySelector('[data-atlas-field="'+CSS.escape(field)+'"]')?.setAttribute('aria-current','true');
  pane.scrollTop = scroll;
  captionFor(state.key);
  queue();
});
