(async page => {
  // Serve public/ locally; every API request in this test is intercepted.
  if (!['127.0.0.1','localhost'].includes(await page.evaluate(() => location.hostname))) throw new Error('Expected a local test server');
  await page.setViewportSize({width:1699,height:828});
  const part = 'SC90000000042';
  const other = 'SC90000000043';
  const calls = [];
  const failures = [];
  let platform = false;
  let partial = false;
  let wrongTarget = false;
  page.on('pageerror', error => failures.push(error.message));
  const record = (name,value) => ({name,rows:[{id:name + '/1',label:name + ' 生产单据',value}],issues:[]});
  const assert = (condition,message) => { if (!condition) throw new Error(message); };
  await page.route('**/api/**', async route => {
    const request = route.request();
    const path = request.url().slice(request.url().indexOf('/api/'));
    const body = request.postDataJSON();
    calls.push({path,body});
    if (request.method() === 'POST') assert((await request.allHeaders())['x-requested-with'] === 'quality-sync','Missing request header');
    let result;
    if (path === '/api/status') {
      result = {mode:'sqlserver',lookupOnly:true,part,allowPartSelection:true,previewPart:part,writeEnabled:false,platform};
    } else if (path === '/api/lookup') {
      result = {part:body.part,queriedAt:'2026-12-11T04:00:00Z',salesReference:{status:'linked',salesOrder:'S-100',quality:'SALES-0'},
        domains:[record('u8','A'),record('kfu','B'),record('qinzhe','C')]};
    } else if (path === '/api/readonly-preview') {
      assert(JSON.stringify(Object.keys(body).sort()) === '["part","target"]' && body.part === part,'Wrong preview payload');
      const {target} = body;
      const domains = [record('u8',null),record('kfu',target),record('qinzhe','OLD')];
      for (const d of domains) {
        for (const row of d.rows) Object.assign(row,{before:row.value,after:target,action:row.value === target ? 'unchanged' : 'change'});
      }
      const qz = domains[2];
      Object.assign(qz.rows[0],{label:'流转卡.组合字段',storedValue:'DRAW-OLD',prefix:'DRAW-',before:'DRAW-OLD',after:'DRAW-' + target,
        sourceLocation:{instance:'RC-58',row:'12',partFields:['零件编号']}});
      Object.assign(qz,{
        preserved:[{label:'已归档流转卡',count:2,reason:'保留归档时记录。'}],
        findings:[{label:'生产明细线索',count:1,reason:'待核实零件归属。'}],
        certificates:[{id:'CERT-58',rcId:'RC-58',part,component:'DRAW',quality:'OLD'}]
      });
      if (partial) {
        domains[1] = {name:'kfu',unavailable:true,issues:['KFU 本次读取失败。'],rows:[]};
        qz.rows[0].action = 'review';
      }
      result = {part,target:wrongTarget ? 'INCORRECT' : target,queriedAt:'2026-12-11T04:01:00Z',
        status:partial ? 'needs_review' : 'preview',domains,...(platform ? {draftId:'D-42'} : {})};
    } else if (platform && path === '/api/platform/save') {
      assert(JSON.stringify(body) === JSON.stringify({part,id:'D-42'}),'Saved another draft');
      result = {id:'P-42'};
    } else {
      failures.push('Unexpected route ' + path);
      return route.fulfill({status:403,json:{error:'未开放此接口。'}});
    }
    return route.fulfill({json:result});
  });
  try {
    await page.reload();
    await page.getByRole('heading',{name:'关联记录 · ' + part}).waitFor();
    const targetInput = page.getByLabel('新质量编号',{exact:true});
    const sc = page.getByLabel('勤哲零件编号');
    const submit = page.getByRole('button',{name:'预览改号',exact:true});
    const save = page.getByRole('button',{name:'保存本次预览',exact:true});
    const dirs = page.getByRole('link',{name:'数据目录与预览记录',exact:true});
    const preview = page.getByRole('heading',{name:'改号预览 · ' + part});
    assert(await targetInput.inputValue() === '' && await submit.isDisabled() && !await dirs.isVisible(),'Initial target/scope incorrect');
    assert(await page.evaluate(() => navigator.userAgent.includes('Edg/') && innerWidth === 1699 && innerHeight === 828 && visualViewport.scale === 1),
      'Expected the desktop Edge viewport');
    await targetInput.fill('PMO-ABC');
    await targetInput.press('Enter');
    await preview.waitFor();
    await page.getByText('本次仅读取正式数据。下表按单据列出关联字段；销售订单仅供追溯来源。').waitFor();
    assert(!await page.locator('#operation-actions').isVisible() && !await save.isVisible() && !await dirs.isVisible() &&
      !await page.getByText('SALES-0',{exact:true}).count(), 'Preview exposed a write, platform action, or sales as an affected row');
    const cells = await page.locator('.preview-fields tbody tr').evaluateAll(rows => rows.map(tr => [...tr.cells].slice(2).map(td => td.textContent)));
    assert(JSON.stringify(cells) === JSON.stringify([['未填写','PMO-ABC','拟改'],['PMO-ABC','PMO-ABC','已是目标值'],['DRAW-OLD','DRAW-PMO-ABC','拟改']]),
      'Incorrect old/new values or action for ordinary/composite fields');
    for (const text of ['表单 RC-58 · 第 12 行','已归档流转卡（2 条）','生产明细线索（1 条）','待核验的产品合格证']) await page.getByText(text,{exact:true}).waitFor();
    assert(await page.locator('#query-time').getAttribute('datetime') === '2026-12-11T04:01:00Z' && await page.evaluate(() => document.documentElement.scrollWidth === document.documentElement.clientWidth), 'Preview time or layout incorrect');
    await targetInput.fill('PMO-NEXT');
    assert(!await preview.isVisible() && !await page.locator('.preview-fields').count() && !await save.isVisible(), 'Changed target retained old preview');
    partial = true;
    await submit.click();
    await preview.waitFor();
    await page.getByText('KFU 本次读取失败。',{exact:true}).waitFor();
    await page.getByText('预览范围待核实，请查看各系统的读取情况和记录说明。').waitFor();
    await page.locator('.preview-fields tr').getByText('待核实',{exact:true}).waitFor();
    await page.getByRole('button',{name:'返回查询结果'}).click();
    assert(!await preview.isVisible() && await page.locator('#query-time').getAttribute('datetime') === '2026-12-11T04:00:00Z', 'Returning restored the wrong data timestamp');
    wrongTarget = true;
    await submit.click();
    await page.getByText('预览返回的零件编号或目标质量编号与本次输入不一致。').waitFor();
    assert(!await preview.isVisible(), 'Wrong target rendered as a valid preview');
    await sc.fill(other);
    await sc.press('Enter');
    await page.getByRole('heading',{name:'关联记录 · ' + other}).waitFor();
    assert(!await targetInput.isVisible() && !await save.isVisible() && !await preview.isVisible(), 'Other part retained preview authority');
    platform = true; wrongTarget = false; partial = false;
    await page.reload();
    await page.getByRole('heading',{name:'关联记录 · ' + part}).waitFor();
    assert(await dirs.getAttribute('href') === '/platform.html' && await dirs.isVisible(), 'Missing platform navigation');
    await targetInput.fill('PMO-SAVE');
    await submit.click();
    await preview.waitFor();
    await save.click();
    await page.getByText('已存入中台预览记录　P-42',{exact:true}).waitFor();
    assert(!await save.isVisible() && !await page.locator('#operation-actions').isVisible(), 'Save allowed a duplicate or exposed execution');
    await targetInput.fill('NEW-UNSAVED');
    assert(!await preview.isVisible() && !await save.isVisible() && !await page.getByText('已存入中台预览记录　P-42',{exact:true}).count(), 'Previous save retained after editing');
    assert(calls.filter(c => c.path === '/api/platform/save').length === 1 && !failures.length,failures.join('; ') || 'Unexpected saves');
    return {readOnlyPreview:true,changeAndUnchanged:true,reviewAndUnavailable:true,stalePreviewCleared:true,
      archivedAndCertificates:true,platformDraftSave:true,desktopGeometry:true,browserErrors:failures};
  } finally {
    await page.unroute('**/api/**');
  }
})
