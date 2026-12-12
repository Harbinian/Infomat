(async page=>{
  // Both routes run against the static public directory with synthetic API responses.
  await page.setViewportSize({width:1699,height:828});
  const root=await page.evaluate(()=>location.origin);
  if (!root.startsWith('http://127.0.0.1:')) throw Error('Expected a local static fixture');
  const part='SC90000000012',target='NEW-2',id='e11edc23-9753-48b6-a68a-1c008aeb9627';
  const check=(ok,message)=>{if(!ok) throw Error(message);};
  const row={account:'333',interfaceId:'8002',storedPart:part,orderCode:'SC9000000001',headerId:'7001',detailId:'7102',value:'OLD'};
  const unique={status:'unique',rows:[row]};
  const duplicate={status:'multiple',rows:[row,{...row,account:'444',interfaceId:'8004',value:'<em>OTHER</em>',
    headerId:null,detailId:'0'.repeat(90),orderCode:'Y'.repeat(140)},{...row,interfaceId:'8010',value:''}]};
  const errors=[],attempts=[];
  let current=duplicate,refused=false;
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/api/**',async route=>{
    const path=new URL(route.request().url()).pathname;
    const status=current===unique?'preview':'needs_review';
    const domains=['u8','kfu','qinzhe'].map(name=>({name,issues:[],...(name==='kfu'?{kfuCheck:current}:{}),
      rows:[{id:name,label:name,value:'OLD',before:'OLD',after:target,action:'change'}]}));
    const card={ownCardStatus:'not_issued',ownCardIssues:[],ownCards:[],part,drawing:'DW',issues:[],kfuCheck:current};
    const occupied={items:[],offset:0,total:0,nextOffset:null,issues:[]};
    const transfer={...card,kind:'transfer-correction',id,target,status,writeAllowed:true,permissionIssues:[],
      rows:['kfu','qinzhe'].map(system=>({system,label:system,before:'OLD',after:target})),
      evidence:[{part:'SC90000000014',quality:'OLD',archiveState:'active'}],targetEvidence:[]};
    const answer=json=>route.fulfill({json});
    if(path==='/api/status') return answer({platform:true,mode:'sqlserver',transferCorrection:true,transferOccupied:true,
      authenticated:true,authRequired:true,writeEnabled:true,allowPartSelection:true,writeScope:'selected-part',previewScope:'selected-part'});
    if(path==='/api/lookup') return answer({part,domains,writeAccess:{part,allowed:current===unique,
      domains:domains.map(d=>({name:d.name,allowed:d.name!=='kfu'||current===unique,fields:[]}))}});
    if(path==='/api/readonly-preview') return answer({part,target,status,domains,draftId:id});
    if(path==='/api/platform/transfer-occupied') return answer({...card,...occupied,current:'OLD',pending:{...occupied,
      total:1,items:[{quality:'PENDING',matchesCurrent:false,owners:[{part:'SC90000000017'}]}]}});
    if(path==='/api/platform/transfer-preview') return answer(transfer);
    if(path==='/api/platform/transfer-history'||path==='/api/platform/operations') return answer({operations:[]});
    if(path==='/api/platform/operation' && refused) return route.fulfill({status:404,json:{error:'未生成单据'}});
    if(path==='/api/platform/execute') {
      attempts.push(path);refused=true;
      return route.fulfill({status:409,json:{error:'提交复核发现重复记录',kfuCheck:duplicate}});
    }
    if(path==='/api/platform/transfer-execute'){
      attempts.push(path);
      return answer({...transfer,status:'conflict',kfuCheck:duplicate,writeAllowed:false});
    }
    throw Error('Unexpected request '+path);
  });
  const list=page.getByRole('table',{name:'KFU 同编号生产订单明细'});
  async function verifyDuplicates(){
    await list.waitFor();
    const cells=await list.locator('tbody tr').evaluateAll(trs=>trs.map(tr=>Array.from(tr.cells,c=>c.textContent)));
    check(cells.length===3 && cells[0][0]==='333' && cells[2][4]==='8010' && cells[2][2]==='空字符串','Missing duplicate rows');
    check(cells[1].join('|')===['444',part,'<em>OTHER</em>','Y'.repeat(140),'8004','未填写','0'.repeat(90)].join('|'),'Raw identifiers or values lost');
    check(!await list.locator('em').count(),'Markup was interpreted');
    check(await list.evaluate(table=>devicePixelRatio===1 && innerWidth===1699 && innerHeight===828 &&
      document.documentElement.scrollWidth<=innerWidth && table.parentElement.scrollWidth<=table.parentElement.clientWidth &&
      [...table.querySelectorAll('td')].every(c=>c.scrollWidth<=c.clientWidth)),'KFU detail overflow');
  }

  await page.goto(root+'/');
  await page.locator('#part').fill(part);
  await page.locator('#lookup-button').click();
  await verifyDuplicates();
  check(!await page.locator('#write-access').isVisible(),'Duplicate rows mislabeled as missing SQL rights');
  await page.locator('#target').fill(target);await page.locator('#preview-button').click();
  await page.getByRole('heading',{name:'改号预览 · '+part}).waitFor();
  await verifyDuplicates();
  check(!await page.locator('#stage-write').isVisible(),'Duplicate KFU preview can be submitted');
  current={status:'missing',rows:[]};await page.locator('#lookup-button').click();
  await page.getByRole('heading',{name:/未查到该零件编号/}).waitFor();
  check(!await list.count(),'Missing KFU references retained old rows');
  current=unique;await page.locator('#lookup-button').click();
  await page.locator('.kfu-check').getByText(/仅 1 条记录/).waitFor();
  await page.locator('#target').fill(target);await page.locator('#preview-button').click();
  await page.locator('#stage-write').click();await page.locator('#confirm-write').click();
  await page.getByText('提交复核发现重复记录').waitFor();
  await verifyDuplicates();
  check(!await page.locator('#stage-write').isVisible(),'HTTP 409 kept an obsolete preview actionable');
  await page.locator('#part').fill('SC90000000011');
  check(!await list.count(),'Previous SC rows retained');

  await page.goto(root+'/transfer.html#'+part);
  const numbers=page.locator('#load-occupied'),preview=page.locator('#preview'),stage=page.locator('#stage');
  current={status:'unavailable',rows:[]};
  await numbers.click();
  await page.getByRole('heading',{name:/跨账套查询未完成/}).waitFor();
  await page.getByText('PENDING',{exact:true}).waitFor();
  current=duplicate;
  await numbers.click();await verifyDuplicates();
  await page.getByText('PENDING',{exact:true}).waitFor();
  await page.locator('#target').fill(target);await preview.click();
  await page.locator('#detail-state').getByText('待核实').waitFor();
  await verifyDuplicates();
  check(!await stage.isVisible(),'Transfer duplicates could be submitted');
  current=unique;await preview.click();await stage.waitFor();
  current=duplicate;await numbers.click();await verifyDuplicates();
  check(!await stage.isVisible(),'New duplicate row left a pending transfer actionable');
  current=unique;await preview.click();await stage.click();await page.locator('#confirm').click();
  await page.locator('#detail-state').getByText('数据已变化').waitFor();
  await verifyDuplicates();
  check(!await stage.isVisible(),'Transfer conflict retained a write action');
  await page.locator('#part').fill('SC90000000019');
  check(!await list.count(),'Transfer rows retained across SC changes');
  check(attempts.length===2 && !errors.length,'Unexpected submits or errors '+errors.join(' '));
  return {lookup:true,preview:true,occupied:true,transfer:true,readback:true,drift:true,missing:true,unavailable:true,escaped:true,viewport:true,errors};
})
