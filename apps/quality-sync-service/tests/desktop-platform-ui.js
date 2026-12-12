(async page => {
  // Start at platform.html on a local static server. All API replies are isolated fixtures.
  if (!(await page.evaluate(()=>location.hostname==='127.0.0.1' && location.pathname==='/platform.html')))
    throw Error('Expected a local platform page');
  await page.setViewportSize({width:1699,height:828});
  const part = 'SC9000000042', other='SC9000000043', id='fixture-record', time='2026-01-09T05:12:00.000Z';
  const target = '<em>QA-NEW</em>';
  const summary = {part,id,target,queriedAt:time,savedAt:time};
  const failures=[],calls=[];
  let history='saved', catalog='ready';
  page.on('pageerror',err=>failures.push(err.message));
  await page.route('**/api/**',async route=>{
    const address = route.request().url();
    const pathname = address.slice(address.indexOf('/api/'));
    const body=route.request().postDataJSON();
    calls.push(pathname);
    if (body && (![part,other].includes(body.part) || (await route.request().allHeaders())['x-requested-with'] !== 'quality-sync'))
      failures.push('Part or origin guard missing');
    let result;
    if (pathname==='/api/status') result={platform:true,previewScope:'selected-part'};
    else if (pathname==='/api/platform/catalog') {
      if (catalog==='error') return route.fulfill({status:503,json:{error:'目录读取失败'}});
      result={sources:[{id:'u8',name:'用友 U8',engine:'SQL Server',access:'只读'},
        {id:'qinzhe',name:'勤哲',engine:'SQL Server',access:'只读'}],
        fields:[{sourceId:'qinzhe',tableName:'dbo.单工序检验',fieldName:'质量编号',role:'生产质量编号',matchFields:['零件编号'],description:'按零件定位。'}],
        rules:[{sourceId:'qinzhe',id:'rule',description:'按工序定位。'}]};
    } else if (pathname==='/api/platform/history') {
      if (history==='error') return route.fulfill({status:503,json:{error:'历史读取失败'}});
      result=history==='empty' || body.part===other ? [] : [summary];
    } else if (pathname==='/api/platform/detail' && body.part===part && body.id===id) result={...summary,preview:{...summary,status:'needs_review',domains:[
      {name:'u8',rows:[],unavailable:true,issues:['预览时读取失败。']},
      {name:'qinzhe',rows:[{id:'row',label:'单工序检验.类别质量编号',before:null,after:target,action:'review',
        sourceLocation:{instance:'REC-01',row:'1',operation:'OP-02',partFields:['零件编号']}}],
        preserved:[{label:'归档流转卡',count:2,reason:'保留当时值'}],findings:[{label:'打印线索',count:1,reason:'待核实'}],
        certificates:[{rcId:'CERT-01',rowNo:'2',component:'CP-1',quality:'OLD'}]}]}};
    else throw Error('Unexpected request '+pathname);
    return route.fulfill({json:result});
  });
  await page.goto((await page.evaluate(()=>location.origin))+'/platform.html#catalog/'+part);
  await page.reload();
  await page.getByRole('heading',{name:'用友 U8关联规则'}).waitFor();
  await page.getByRole('button',{name:/勤哲/}).click();
  await page.getByRole('cell',{name:'dbo.单工序检验'}).waitFor();
  await page.getByText('按工序定位。',{exact:true}).waitFor();
  catalog='error'; await page.getByRole('button',{name:'刷新目录'}).click();
  await page.getByRole('alert').filter({hasText:'目录读取失败'}).waitFor();
  catalog='ready'; await page.getByRole('button',{name:'刷新目录'}).click();
  await page.getByRole('cell',{name:'dbo.单工序检验'}).waitFor();
  await page.getByRole('link',{name:'预览记录',exact:true}).click();
  if(await page.getByLabel('勤哲零件编号').inputValue()!==part) failures.push('History link lost the selected part');
  await page.getByRole('heading',{name:part+' · 目标质量编号 '+target}).waitFor();
  await page.getByRole('cell',{name:'未填写',exact:true}).waitFor();
  await page.getByText('表单 REC-01 · 第 1 行').waitFor();
  await page.getByText('归档流转卡',{exact:false}).waitFor();
  await page.getByText('表单 CERT-01',{exact:false}).waitFor();
  if (await page.locator('#saved-detail em').count()) failures.push('Inserted markup executed');
  const frame = await page.evaluate(()=>({width:innerWidth,height:innerHeight,scale:devicePixelRatio,
    overflow:document.documentElement.scrollWidth>innerWidth}));
  if (frame.width!==1699 || frame.height!==828 || frame.scale!==1 || frame.overflow) throw Error(JSON.stringify(frame));
  await page.getByLabel('勤哲零件编号').fill(other);
  if(await page.getByText('表单 REC-01 · 第 1 行').count()) failures.push('Prior part remained after switching');
  await page.getByRole('button',{name:'查询记录'}).click();
  await page.getByRole('status').filter({hasText:'暂无已保存的预览'}).waitFor();
  await page.getByLabel('勤哲零件编号').fill(part);
  await page.getByRole('button',{name:'查询记录'}).click();
  await page.getByRole('heading',{name:part+' · 目标质量编号 '+target}).waitFor();
  history='error'; await page.getByRole('button',{name:'刷新记录'}).click();
  await page.getByRole('alert').filter({hasText:'历史读取失败'}).waitFor();
  if (await page.getByText('表单 REC-01 · 第 1 行').count()) failures.push('Old detail survived refresh');
  if (failures.length) throw Error(failures.join(', '));
  return {viewport:frame,apiCalls:calls.length,passed:true};
})
