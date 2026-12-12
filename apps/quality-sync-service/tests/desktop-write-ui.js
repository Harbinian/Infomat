(async page=>{
  // Run against a static copy of public/. No request reaches a business database.
  await page.setViewportSize({width:1699,height:828});
  if ((await page.evaluate(()=>location.hostname))!=='127.0.0.1') throw new Error('Expected local fixture');
  const root=(await page.evaluate(()=>location.origin))+'/';
  const loginMarkup=await (await page.request.get(root+'login.html')).text();
  const appMarkup=await (await page.request.get(root+'index.html')).text();
  const events=[],errors=[];
  const first='SC90000041',part='SC90000042',target='TEST-X',id='26bee12d-53fc-4172-9c30-f5357132a5a6';
  const domains=['u8','kfu','qinzhe'].map(name=>({name,issues:[],rows:[{id:name+'-r',label:name+'字段',value:'OLD'}]}));
  const cert={rcId:'RC-1',part,component:'DRAW',quality:'OLD'};
  domains[2].certificates=[cert];
  let signed=false,granted=false,op=null;
  const access=(sc)=>({part:sc,allowed:granted,domains:domains.map(d=>({
    name:d.name,allowed:granted || d.name!=='u8',fields:[{table:'dbo.test',field:'Quality',read:true,update:granted || d.name!=='u8',writableDatabase:true}]}))});
  const check=(v,text)=>{if(!v)throw new Error(text);};
  page.on('pageerror',e=>errors.push(e.message));
  await page.route(root,route=>route.fulfill({contentType:'text/html; charset=utf-8',body:signed?appMarkup:loginMarkup}));
  await page.route('**/api/**',async route=>{
    const req=route.request(),path=req.url().slice(root.length-1),body=req.postDataJSON();
    if(req.method()==='POST')check((await req.allHeaders())['x-requested-with']==='quality-sync','Missing CSRF header');
    events.push(path);
    let data;
    if(path==='/api/login') {
      check(body.username==='fixture' && body.password===' fixture secret ' && body.qinzheUsername==='fixture-mes' &&
        body.qinzhePassword===' other fixture ','Login lost the exact fixture credentials');
      signed=true;data={authenticated:true};
    } else if(path==='/api/logout') {signed=false;data={ok:true};}
    else if(path==='/api/status') {
      data={authenticated:true,authRequired:true,currentUser:'fixture',mode:'sqlserver',lookupOnly:false,writeEnabled:true,
        allowPartSelection:true,platform:true,writeScope:'selected-part',previewScope:'selected-part'};
    } else if(path==='/api/lookup') data={part:body.part,domains,writeAccess:access(body.part),queriedAt:'2026-12-11T01:00:00Z'};
    else if(path==='/api/platform/write-access') data=access(body.part);
    else if(path==='/api/readonly-preview') data={part:body.part,target:body.target,draftId:body.part===part?id:'draft-first',status:'preview',queriedAt:'2026-12-11T01:10:00Z',
      domains:domains.map(d=>({...d,certificates:d.certificates?.map(c=>({...c,part:body.part})),rows:d.rows.map(r=>({...r,before:r.value,after:body.target,action:'change'}))}))};
    else if(path==='/api/platform/execute') {
      check(granted&&body.part===part&&body.id===id&&body.target===target&&body.confirmedTarget===target,'Wrong write intent');
      const retry=!!op;op={part,id,target,status:retry?'certificate_pending':'partial',createdAt:'2026-12-11T01:12:00Z',
        domains:domains.map((d,i)=>({...d,status:retry||!i?'complete':'failed',...(retry||!i?{after:d.rows.map(r=>({...r,value:target})),confirmedAt:'2026-12-11T01:13:00Z'}:{})})),
        ...(retry?{sqlVerifiedAt:'2026-12-11T01:14:00Z'}:{})};data=op;
    } else if(path==='/api/platform/operations') data={operations:op?.part===body.part?[op]:[]};
    else if(path==='/api/platform/operation'||path==='/api/platform/recheck') {
      check(op && body.part===op.part && body.id===op.id,'Wrong operation scope');data=op;
    }
    else throw Error('Unexpected fixture route '+path);
    await route.fulfill({json:data});
  });
  await page.goto(root);
  await page.getByLabel('数据库用户名',{exact:true}).fill('fixture');
  await page.getByLabel('数据库密码',{exact:true}).fill(' fixture secret ');
  await page.getByLabel('勤哲使用另一个数据库账号').check();
  await page.getByLabel('勤哲用户名',{exact:true}).fill('fixture-mes');
  await page.getByLabel('勤哲密码',{exact:true}).fill(' other fixture ');
  await page.getByRole('button',{name:'登录',exact:true}).click();
  const submit=page.getByRole('button',{name:'预览改号'});
  const partInput=page.getByLabel('勤哲零件编号',{exact:true});
  const targetInput=page.getByLabel('新质量编号',{exact:true});
  const lookup=async(sc)=>{
    await partInput.fill(sc);await page.getByRole('button',{name:'查询零件'}).click();
    await page.getByRole('heading',{name:'关联记录 · '+sc}).waitFor();
  };
  await partInput.waitFor();
  check(await partInput.inputValue()==='' && !events.includes('/api/lookup'),'Unexpected startup part or automatic lookup');
  await lookup(first);
  await page.getByText('用友 U8 的改号权限尚未通过核对。').waitFor();
  await page.getByText('查看需要核对的字段权限').click();
  await page.getByText(/dbo.test.Quality.*缺少更新权限/).waitFor();
  await page.getByLabel('新质量编号',{exact:true}).fill(target);
  await submit.click();
  await page.getByRole('heading',{name:'改号预览 · '+first}).waitFor();
  check(!await page.locator('#stage-write').isVisible(),'Insufficient rights exposed execute');
  granted=true;await lookup(first);
  await page.getByLabel('新质量编号',{exact:true}).fill(target);
  await submit.click();
  const stage=page.getByRole('button',{name:'办理改号'});
  const confirm=page.getByRole('button',{name:'确认写入三套系统'});
  await stage.click();
  check((await page.getByRole('dialog').innerText()).includes(target),'Target missing from confirmation');
  await page.getByRole('button',{name:'取消',exact:true}).click();
  check(!events.includes('/api/platform/execute'),'Cancel issued a write');
  await targetInput.fill('TEST-Y');await targetInput.fill(target);
  check(!await stage.isVisible(),'Restoring an edited target reused its previous preview');
  await submit.click();await stage.waitFor();
  await partInput.fill(part);
  check(!await stage.isVisible() && !await targetInput.isVisible(),'Changing parts retained another preview');
  await lookup(part);
  check(await targetInput.inputValue()==='' && !await stage.isVisible(),'New lookup reused the previous preview or target');
  check((await page.locator('#platform-link').getAttribute('href')).endsWith('#catalog/'+part),'History link lost the queried part');
  await targetInput.fill(target);await submit.click();
  await page.getByRole('heading',{name:'改号预览 · '+part}).waitFor();
  await stage.click();await confirm.click();
  await page.getByRole('heading',{name:'调整记录 · '+part}).waitFor();
  check(await page.getByRole('columnheader',{name:'最近回读值'}).count()===3,'No per-domain readback');
  await page.reload();
  await lookup(first);
  await page.getByRole('button',{name:'调整记录',exact:true}).click();
  await page.getByText('本工作台暂无调整记录。').waitFor();
  await partInput.fill(part);
  await page.getByRole('button',{name:'调整记录',exact:true}).click();
  await page.locator('#history .history-item').click();
  await page.getByRole('button',{name:'重试未完成的系统'}).click();await confirm.click();
  await page.getByRole('heading',{name:'人工核验合格证',exact:true}).waitFor();
  await page.getByRole('button',{name:'重新回读三库'}).click();
  await page.waitForFunction(()=>!document.querySelector('#execute-button').disabled);
  check(events.filter(p=>p==='/api/platform/execute').length===2&&events.filter(p=>p==='/api/platform/recheck').length===1,'Incorrect retry or recheck');
  check(await page.evaluate(()=>document.documentElement.scrollWidth===innerWidth&&devicePixelRatio===1),'Desktop geometry');
  await page.goto(root+'styles.css');
  const arrival=events.length;
  await page.goto(root+'#'+first);
  await page.waitForFunction(sc=>document.querySelector('#part').value===sc,first);
  check(await page.locator('#target').inputValue()==='' && !await submit.isVisible() && !await stage.isVisible(),
    'Transfer arrival retained previous target or actions');
  check(events.slice(arrival).join(',')==='/api/status','Opening a transfer link submitted a business request');
  await page.getByRole('button',{name:'退出登录'}).click();
  await page.getByRole('heading',{name:'登录质量编号工作台'}).waitFor();
  check(!errors.length,errors.join('\n'));
  return {login:true,blockedFields:true,separateParts:true,freshPreviewAfterEdit:true,confirmedWrite:true,recovery:true,readback:true,transferArrival:true,logout:true,errors};
})
