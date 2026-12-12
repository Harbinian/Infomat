(async page => {
  await page.setViewportSize({width:1699,height:828});
  const root = await page.evaluate(() => location.origin);
  if (!root.startsWith('http://127.0.0.1:')) throw Error('Expected a local static fixture');
  const first = 'SC900011', second = 'SC900012', calls = [], errors = [];
  const fieldValue = '标识'.repeat(90) + '\n<原文>';
  const issues = ['实例 R-3 第 1 行需核实归属'];
  const cards = [
    {template:'10.1',instance:'R-1',row:'1',archiveState:'active',fields:[
      {name:'数量',value:'0'},{name:'合格证二维码',value:'pic-01',kind:'imageReference'},{name:'备注',value:fieldValue}]},
    {template:'10.1',instance:'R-2',row:'2',archiveState:'archived',fields:[{name:'质量编号',value:'OLD'}]},
    {template:'10.1',instance:'R-2',row:'3',archiveState:'unknown',fields:[{name:'是否隔离',value:'false'}]},
  ];
  const ensure = (ok,message) => { if (!ok) throw Error(message); };
  let reply = {part:first,cards,issues}, lateRoute, hold = false;
  page.on('pageerror',e => errors.push(e.message));
  await page.route('**/api/**',async route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    calls.push(path);
    if (path === '/api/status') return route.fulfill({json:{platform:true,authenticated:true,authRequired:true,
      traceFields:true,previewScope:'selected-part',mode:'sqlserver',allowPartSelection:true,lookupOnly:true,writeEnabled:false}});
    if (path !== '/api/platform/trace-fields') throw Error('Unexpected API '+path);
    const {part} = request.postDataJSON();
    ensure([first,second].includes(part) && Object.keys(request.postDataJSON()).length === 1,'Wrong part request');
    ensure(request.method() === 'POST' && (await request.allHeaders())['x-requested-with'] === 'quality-sync','Wrong request method or headers');
    if (hold) { lateRoute = route; hold = false; return; }
    await route.fulfill({status:reply.error ? 503 : 200,json:reply});
  });
  await page.goto(root);
  const input = page.getByLabel('勤哲零件编号');
  const trace = page.getByRole('button',{name:'提取追溯页字段'});
  const panel = page.locator('#trace-section'), status = panel.getByRole('status');
  await trace.waitFor();
  await input.fill('SCx');
  ensure(await trace.isDisabled(),'Invalid SC could be submitted');
  await input.fill(first);await trace.click();
  await status.getByText(first+' · 已提取 3 条追溯记录').waitFor();
  await panel.getByRole('cell',{name:'0',exact:true}).waitFor();
  await panel.getByText('图片编号',{exact:true}).waitFor();
  ensure((await panel.getByRole('cell',{name:/<原文>/}).textContent()) === fieldValue,'Long or multiline value changed');
  await panel.getByText(issues[0],{exact:true}).waitFor();
  await panel.getByText('流转卡 R-2 · 第 3 行',{exact:true}).click();
  await panel.getByRole('cell',{name:'false',exact:true}).waitFor();
  ensure(await panel.getByText('已归档',{exact:true}).isVisible() && await panel.getByText('归档待核实',{exact:true}).isVisible(),'Missing archive state');
  const viewport = await page.evaluate(() => ({width:innerWidth,height:innerHeight,dpr:devicePixelRatio,overflow:document.documentElement.scrollWidth>innerWidth}));
  ensure(viewport.width===1699 && viewport.height===828 && viewport.dpr===1 && !viewport.overflow,'Unexpected desktop geometry');
  hold = true;
  await Promise.all([page.waitForRequest('**/api/platform/trace-fields'),trace.click()]);
  await input.fill(second);
  ensure(!await panel.isVisible(),'Prior results visible after part change');
  reply = {part:second,cards:[],issues:[issues[0]]};
  await trace.click();await status.getByText(/暂无可确认归属/).waitFor();
  await Promise.all([page.waitForResponse('**/api/platform/trace-fields'),lateRoute.fulfill({json:{part:first,cards,issues:[]}})]);
  ensure((await status.innerText()).startsWith(second) && !await panel.getByText('流转卡 R-1 · 第 1 行').count(),'Late reply replaced current part');
  reply = {part:second,cards:[],issues:[]};
  await trace.click();await status.getByText(/未查到本件的追溯记录/).waitFor();
  reply = {error:'当前账号无法读取追溯页。'};
  await trace.click();await status.getByText(/当前账号无法读取追溯页/).waitFor();
  await panel.getByRole('button',{name:'收起追溯页'}).click();
  ensure(!await panel.isVisible() && await trace.evaluate(e => e === document.activeElement),'Close did not return focus');
  ensure(!errors.length && !calls.includes('/api/lookup'),'Unexpected browser errors or three-database lookup');
  return {viewport,traceReads:calls.filter(p=>p.endsWith('/trace-fields')).length,passed:true};
})
