(async page=>{
  // Serve public/ on loopback. No browser request reaches a source database.
  await page.setViewportSize({width:1699,height:828});
  const origin=await page.evaluate(()=>location.origin);
  if (!origin.startsWith('http://127.0.0.1:')) throw Error('Expected local fixture');
  const first='SC90000012',part='SC90000013',target='NEW-002',old='IN-001';
  const id='a1609c6f-8f08-4d08-bf90-c623285d71d1';
  const ensure=(ok,message)=>{if (!ok) throw Error(message);};
  const calls=[],errors=[];
  let granted=false, op, late, hold=false, occupied=false, writeEnabled=true, ttl=30*60000;
  let holdOccupied=false, lateOccupied, occupiedEnabled=true, unresolved=false;
  let cardStatus='not_issued';
  const cardState=()=>({
    ownCardStatus:cardStatus,
    ownCards:cardStatus==='issued'?[{template:'10.1',instance:'OWN-CARD',row:'7',archiveState:'archived',drawing:'OTHER',quality:'ELSE'}]:[],
    ownCardIssues:cardStatus==='issued'?['本件已下发流转卡，不能只改 KFU 和勤哲中间表。']:
      cardStatus==='uncertain'?['本件关联的流转卡归属待核实。']:[],
  });
  const occupiedResult=(sc,offset,pendingOffset=0)=>({
    ...cardState(),
    kfuCheck:{status:'unique',rows:[{account:'333',interfaceId:'8002',storedPart:sc,value:old}]},
    part:sc,drawing:'DRAW-8',current:old,offset,total:26,nextOffset:offset?null:25,issues:[],
    pending:{offset:pendingOffset,total:26,nextOffset:pendingOffset?null:25,issues:[],
      items:Array.from({length:pendingOffset?1:25},(_,index)=>({
        quality:!index && !pendingOffset ? target : 'PENDING-'+(index+pendingOffset),matchesCurrent:false,
        owners:[{part:'SC90000009',template:'61.1',instance:'MID-'+(index+pendingOffset),row:'6'}],
      }))},
    items:Array.from({length:offset?1:25},(_,index)=>({
      quality:index===0 && !offset?old.toLowerCase():'USED-'+(index+offset),matchesCurrent:index===0 && !offset,
      owners:[{part:'SC90000007',template:'10.1',instance:'USED-CARD-'+(index+offset),row:'3',archiveState:offset?'unknown':'archived'},
        ...(!offset && !index?[{part:'SC90000008',template:'10.1',instance:'USED-ACTIVE',row:'1',archiveState:'active'}]:[])],
    })),
  });
  const draft=(sc,value)=>({
    ...cardState(),
    kind:'transfer-correction',id,part:sc,target:value,drawing:'DRAW-8',status:occupied || cardStatus!=='not_issued'?'needs_review':'preview',
    rows:['kfu','qinzhe'].map((system,i)=>({system,label:i?'生产订单中间表新':'生产订单',id:'row-'+i,before:old,after:value})),
    evidence:[{part:'SC90000007',template:'10.1',instance:'CARD-A',row:'2',drawing:'DRAW-8',quality:old}],
    targetEvidence:occupied?[{part:'SC88',template:'10.1',instance:'CARD-B',row:'1',drawing:'DRAW-8',quality:value}]:[],
    issues:occupied?['新质量编号已使用']:cardState().ownCardIssues,writeAllowed:granted,
    permissionIssues:granted?[]:['KFU 质量编号缺少更新权限'],
    expiresAt:new Date(Date.now()+ttl).toISOString(),
  });
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/api/**',async route=>{
    const request=route.request(),path=new URL(request.url()).pathname;
    calls.push(path);
    if (path==='/api/status') return route.fulfill({json:{platform:true,transferCorrection:true,transferOccupied:occupiedEnabled,
      currentUser:'fixture',authenticated:true,authRequired:true,writeEnabled,lookupOnly:!writeEnabled,allowPartSelection:true,
      writeScope:'selected-part',previewScope:'selected-part'}});
    ensure(request.method()==='POST' && (await request.allHeaders())['x-requested-with']==='quality-sync','Unexpected request');
    const body=request.postDataJSON();
    if(path==='/api/platform/transfer-occupied') {
      ensure(Object.keys(body).length===3 && [0,25].includes(body.offset) && [0,25].includes(body.pendingOffset),'Unexpected number parameters');
      if(holdOccupied) {lateOccupied=route;holdOccupied=false;return;}
      if(unresolved) return route.fulfill({json:{...occupiedResult(body.part,0),items:[],total:0,nextOffset:null,
        issues:['匹配追溯行的零件归属待核实。']}});
      return route.fulfill({json:occupiedResult(body.part,body.offset,body.pendingOffset)});
    }
    if(path==='/api/platform/transfer-preview') {
      ensure(Object.keys(body).length===2,'Unexpected preview parameters');
      if (hold) {late=route;hold=false;return;}
      return route.fulfill({json:draft(body.part,body.target)});
    }
    if(path==='/api/platform/transfer-execute') {
      ensure(granted && writeEnabled && !occupied && cardStatus==='not_issued' && body.part===part && body.target===target &&
        body.confirmedTarget===target && body.id===id && Object.keys(body).length===4,'Wrong write intent');
      const completed=!!op;
      op={...draft(part,target),status:completed?'complete':'partial',writeAllowed:completed,
        createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),
        domains:[{name:'kfu',status:'complete'},{name:'qinzhe',status:completed?'complete':'pending'}]};
      op.rows[0].readback=target;
      if(completed) op.rows[1].readback=target;
      return route.fulfill({json:op});
    }
    if(path==='/api/platform/transfer-history') return route.fulfill({json:{operations:op && body.part===part?[op]:[]}});
    if(path==='/api/platform/transfer-detail') {
      ensure(body.part===part && body.id===id,'Missing record scope');
      return route.fulfill({json:op});
    }
    throw Error('Reached an unrelated workflow '+path);
  });
  await page.goto(origin+'/');
  await page.getByLabel('勤哲零件编号',{exact:true}).fill(part);
  await page.getByRole('link',{name:'转入订单改号',exact:true}).click();
  const input=page.getByLabel('勤哲零件编号',{exact:true}), number=page.getByLabel('新质量编号',{exact:true});
  const preview=page.getByRole('button',{name:'预览转入订单改号'}), stage=page.getByRole('button',{name:'办理本次更正'});
  const confirm=page.getByRole('button',{name:'确认更正两处订单'});
  const occupiedButton=page.getByRole('button',{name:'查看同图号编号'});
  const issuedTab=page.getByRole('button',{name:'已下发占用（26）'}),pendingTab=page.getByRole('button',{name:'待下发参考（26）'});
  await page.waitForFunction(sc=>document.querySelector('#part').value===sc,part);
  await occupiedButton.click();
  await page.getByText('本件原号',{exact:true}).waitFor();
  await page.getByText(/仅 1 条记录（账套 333）/).waitFor();
  ensure(await number.inputValue()==='' && await preview.isDisabled(),'Viewing occupation supplied a new number');
  ensure(await page.locator('#occupied-list').getByText('已归档',{exact:true}).count()===25,'Archived rows absent');
  await page.locator('#occupied-list').getByText('未归档',{exact:true}).waitFor();
  const fits=await page.evaluate(()=>{
    const list=document.querySelector('#occupied-list');
    return document.documentElement.scrollWidth<=innerWidth && list.scrollWidth<=list.clientWidth &&
      list.scrollHeight>list.clientHeight && document.querySelector('#occupied-pages').getBoundingClientRect().bottom<innerHeight;
  });
  ensure(fits,'Occupied numbers or page controls overflow the desktop');
  await page.getByRole('button',{name:'下一页'}).click();
  await page.locator('#occupied-list').getByText('归档待核实').waitFor();
  ensure(await page.getByRole('button',{name:'下一页'}).isDisabled(),'Pagination exceeded last group');
  await pendingTab.click();
  await page.locator('#occupied-list').getByText(target,{exact:true}).waitFor();
  await page.getByText(/仅供选号参考/).waitFor();
  await page.getByRole('button',{name:'下一页'}).click();
  await page.locator('#occupied-list').getByText('PENDING-25').waitFor();
  await issuedTab.click();
  await page.locator('#occupied-list').getByText('归档待核实').waitFor();
  await page.getByRole('button',{name:'上一页'}).click();
  await page.getByText('本件原号',{exact:true}).waitFor();
  await pendingTab.click();
  await page.locator('#occupied-list').getByText(/MID-25/).waitFor();
  await page.getByRole('button',{name:'上一页'}).click();
  await page.locator('#occupied-list').getByText(target,{exact:true}).waitFor();
  await issuedTab.click();
  unresolved=true;await occupiedButton.click();
  await page.getByText('匹配追溯行的零件归属待核实。').waitFor();
  ensure(!await page.locator('#occupied-pages').isVisible(),'Empty list retained pagination');
  unresolved=false;
  holdOccupied=true;
  await Promise.all([page.waitForRequest('**/transfer-occupied'),occupiedButton.click()]);
  await input.fill(first);
  await Promise.all([page.waitForResponse('**/transfer-occupied'),lateOccupied.fulfill({json:occupiedResult(part,0)})]);
  ensure(!await page.locator('#occupied').isVisible(),'Old occupied numbers shown after switching SC');
  await input.fill(part);
  await number.fill(target);
  await preview.click();
  await page.getByText('KFU 质量编号缺少更新权限').waitFor();
  ensure(!await stage.isVisible(),'Denied account could confirm');
  granted=true;occupied=true;
  await preview.click();
  await page.getByRole('heading',{name:'新质量编号已被占用'}).waitFor();
  ensure(!await stage.isVisible(),'Occupied new number could be submitted');
  occupied=false;
  ttl=-1000;await preview.click();
  await page.getByText('这次预览已过期，请重新预览。').waitFor();
  ensure(!await stage.isVisible(),'Expired preview could be submitted');
  ttl=30*60000;
  await preview.click();await stage.waitFor();
  await occupiedButton.click();
  await page.getByText('本件原号',{exact:true}).waitFor();
  ensure(await number.inputValue()===target && await stage.isEnabled(),'Occupied-number read changed the preview');
  await pendingTab.click();
  await page.locator('#occupied-list').getByText(target,{exact:true}).waitFor();
  ensure(await stage.isEnabled(),'Pending reference blocked a free number');
  cardStatus='issued';
  await occupiedButton.click();
  await page.locator('#own-card').getByText(/本件已下发流转卡/).waitFor();
  ensure(!await stage.isVisible(),'Newly issued card did not invalidate the old preview');
  await page.locator('#own-card summary').click();
  await page.locator('#own-card').getByText(/OWN-CARD/).waitFor();
  await preview.click();
  await page.locator('#detail-state').getByText('待核实').waitFor();
  ensure(!await stage.isVisible() && await page.locator('#detail').getByText(/本件已下发流转卡/).count()===1,'Issued blocker missing or duplicated');
  ensure(await page.locator('#detail').getByRole('link',{name:'打开本件三库调整'}).getAttribute('href')==='/#'+part,'Wrong three-way destination');
  cardStatus='uncertain';await preview.click();
  await page.locator('#detail').getByText(/本件关联的流转卡归属待核实/).waitFor();
  ensure(!await stage.isVisible(),'Ambiguous card evidence could be submitted');
  cardStatus='not_issued';await occupiedButton.click();
  await page.locator('#own-card').getByText('本件未下发流转卡').waitFor();
  await preview.click();await stage.waitFor();
  await stage.click();
  await page.getByRole('dialog').getByText(/本次写入范围为 KFU 生产订单/).waitFor();
  ensure((await page.getByRole('dialog').innerText()).includes(target),'Target missing');
  await page.getByRole('button',{name:'取消',exact:true}).click();
  await number.fill('DIFFERENT');await number.fill(target);
  ensure(!await stage.isVisible(),'Restored target reused an old preview');
  hold=true;
  await Promise.all([page.waitForRequest('**/transfer-preview'),preview.click()]);
  await input.fill(first);await number.fill('B');await preview.click();
  await stage.waitFor();
  await Promise.all([page.waitForResponse('**/transfer-preview'),late.fulfill({json:draft(part,target)})]);
  ensure((await page.locator('#detail-context').innerText()).includes(first),'Late reply reused another part');
  ensure(!calls.includes('/api/platform/transfer-execute'),'Cancel or edits triggered a write');
  await input.fill(part);await number.fill(target);await preview.click();await stage.click();await confirm.click();
  await page.locator('#detail-state').getByText('部分完成').waitFor();
  await page.getByRole('cell',{name:'待回读'}).waitFor();
  await page.getByRole('button',{name:'重新核对并续办'}).waitFor();
  const original={...op};
  cardStatus='issued';
  op={...original,...cardState(),status:'conflict'};
  await page.locator('#history button').click();
  await page.locator('#detail').getByText(/已有订单完成更正/).waitFor();
  ensure(!await page.locator('#actions').isVisible(),'Partially applied order allowed a two-system continuation after issue');
  cardStatus='uncertain';
  op={...original,...cardState()};
  await page.locator('#history button').click();
  await page.getByRole('button',{name:'重新核对',exact:true}).click();
  await page.getByRole('dialog').getByText(/确认未下发且核对通过后写入/).waitFor();
  await page.getByRole('button',{name:'取消',exact:true}).click();
  cardStatus='not_issued';
  op=original;
  delete op.ownCardStatus;
  delete op.ownCards;
  delete op.ownCardIssues;
  // An active lock keeps the original operation visible without offering another submit.
  op.status='running';
  await page.reload();
  await page.getByRole('button',{name:'查看本件记录'}).click();
  await page.locator('#history button').click();
  await page.locator('#detail-state').getByText('办理中').waitFor();
  ensure(!await page.locator('#actions').isVisible(),'An active transfer can be submitted twice');
  op.status='partial';
  await page.getByRole('button',{name:'查看本件记录'}).click();
  await page.locator('#history button').click();
  await page.getByRole('button',{name:'重新核对并续办'}).click();await confirm.click();
  await page.locator('#detail-state').getByText('已完成').waitFor();
  ensure(!await page.locator('#actions').isVisible(),'Completed transfer can be executed again');
  writeEnabled=false;
  await page.reload();await number.fill(target);await preview.click();
  await page.getByRole('heading',{name:'转入订单改号预览'}).waitFor();
  ensure(!await stage.isVisible(),'Read-only environment can write');
  await occupiedButton.click();await page.getByText('本件原号',{exact:true}).waitFor();
  occupiedEnabled=false;await page.reload();
  await page.waitForFunction(sc=>document.querySelector('#part').value===sc,part);
  ensure(!await occupiedButton.isVisible(),'Unavailable occupied-number feature exposed');
  ensure(calls.filter(p=>p.endsWith('transfer-execute')).length===2 && !errors.length,'Unexpected writes or errors');
  const viewport=await page.evaluate(()=>({width:innerWidth,height:innerHeight,dpr:devicePixelRatio,overflow:document.documentElement.scrollWidth>innerWidth}));
  ensure(viewport.width===1699 && viewport.height===828 && viewport.dpr===1 && !viewport.overflow,'Desktop layout');
  return {separateWorkflow:true,preview:true,occupiedNumbers:true,pendingReferences:true,issuedGuard:true,independentPages:true,
    protectedCards:true,denied:true,noStaleIntent:true,confirmedWrite:true,resume:true,viewport};
})
