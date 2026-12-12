(async page => {
  // Run with playwright-cli run-code against a local instance opened in Edge.
  const hostname = await page.evaluate(() => location.hostname);
  if (!['127.0.0.1', 'localhost'].includes(hostname)) throw new Error('Expected a local workspace');
  await page.setViewportSize({ width: 1699, height: 828 });
  const part = 'SC90000000012';
  const otherPart = 'SC90000000011';
  const target = 'UI-TEST-NEW';
  const linkedSales = { status: 'linked', salesOrder: 'SO-001', salesLineNo: 2, salesDetailId: '7001', inventoryCode: 'COMPONENT', quality: 'SALES-QA' };
  let salesReference = linkedSales;
  const names = ['u8', 'kfu', 'qinzhe'];
  const certificates = ['RC-01', 'RC-02', 'RC-03', 'RC-04'].map(rcId => ({
    id: 'certificate-' + rcId, part, rcId, component: 'DRAW', quality: 'UI-TEST-OLD'
  }));
  const domains = names.map(name => ({
    name, rows: [{ id: name + '-1', label: name + ' 测试单据', value: 'UI-TEST-OLD',
      note: name === 'kfu' ? '测试单据已有批号。' : '',
      ...(name === 'qinzhe' ? { prefix: 'DRAW-', storedValue: 'DRAW-UI-TEST-OLD',
        sourceLocation: {instance:'rc-lab',row:'4',partFields:['U8零件编号']} } : {}) }], issues: [],
    preserved: name === 'qinzhe' ? [{ label: '归档检验副本', count: 2, reason: '归档时保留原值。' }] : [],
    findings: name === 'qinzhe' ? [{ label: '未核实的检验线索', count: 1, reason: '仅图号相同。' }] : [],
    certificates: name === 'qinzhe' ? certificates : []
  }));
  let op;
  let otherOp;
  let finishExport;
  let startedExport;
  const exportStarted = new Promise(resolve => { startedExport = resolve; });
  const exportRequests = [];
  const exportDirectory = 'C:/quality-desk-test/export';
  const recordRequests = [];
  const completeRequests = [];
  let rejectRecord = true;
  let attempts = 0;
  let writeEnabled = true;
  let readerConfigured = true;
  let viewerMode = false;
  let allowPartSelection = false;
  let wrongViewerPart = false;
  const viewerCalls = [];
  const noMatch = 'SC90000000999';
  let viewerDelay;
  const deferredChecks = () => certificates.map(({ id, rcId, component }) => ({
    id, rcId, component, read: false, verified: false, deferred: true, message: '尚未配置勤哲合格证源图读取接口。'
  }));
  let certificateReads = 0;
  const failures = [];
  page.on('pageerror', err => failures.push(err.message));

  await page.route('**/api/**', async route => {
    const request = route.request();
    const path = request.url().slice(request.url().indexOf('/api/'));
    const body = request.method() === 'POST' ? request.postDataJSON() : null;
    const headers = await request.allHeaders();
    if (body && headers['x-requested-with'] !== 'quality-sync') failures.push('Missing same-origin request header');
    let result;
    if (viewerMode) {
      viewerCalls.push({path, body});
      if (path === '/api/status') result = {mode:'sqlserver',lookupOnly:true,part:otherPart,writeEnabled:false,systems:names,
        ...(allowPartSelection ? {allowPartSelection:true} : {})};
      else if (allowPartSelection && path === '/api/lookup' && body?.part === part) {
        if (viewerDelay) await viewerDelay;
        result = {part:wrongViewerPart ? otherPart : part, queriedAt:'2026-12-11T05:40:00Z',salesReference:{status:'unlinked'},
          domains:[
            {name:'u8',rows:[{id:'u8/333/7/18',label:'用友生产订单 SC9000000001 第 2 行',headerId:'7',detailId:'18',value:'ASSEMBLED-QA'}],issues:[]},
            {name:'kfu',rows:[{id:'kfu/28/333/7/18',label:'KFU 生产订单 SC9000000001 接口行 28',headerId:'7',detailId:'18',value:'ASSEMBLED-QA'}],issues:[]},
            {name:'qinzhe',rows:[
              {id:'traveler',label:'产品制造大纲流转卡_主表.类别质量编号',value:'ASSEMBLED-QA',sourceLocation:{instance:'RC-TRAVELER',row:'1'}},
              {id:'inspection',label:'单工序检验_主表.类别质量编号',value:'INSPECTED-QA',sourceLocation:{instance:'RC-INSPECTION',row:'2'}}
            ],issues:[]}
          ]};
      } else if (allowPartSelection && path === '/api/lookup' && body?.part === noMatch) {
        result = {part:noMatch,salesReference:{status:'unlinked'},domains:names.map(name => ({name,rows:[],issues:[]}))};
      }
      else if (path === '/api/lookup' && body?.part === otherPart) {
        const n = viewerCalls.filter(call => call.path === '/api/lookup').length;
        result = {part:wrongViewerPart ? part : otherPart, queriedAt:'2026-12-11T05:30:0' + n + 'Z', salesReference:linkedSales,
          domains:[
            {name:'u8',rows:[{id:'u8/333/7/17',label:'用友生产订单 SC9000000001 第 1 行',headerId:'7',detailId:'17',value:'LIVE-' + n}],issues:[]},
            {name:'kfu',rows:[{id:'kfu/27/333/7/17',label:'KFU 生产订单 SC9000000001 接口行 27',headerId:'7',detailId:'17',interfaceId:'27',value:'LIVE-' + n,
              note:'KFU 此行标记已入库，接口批号与当前质量编号相同。本次调整只写质量编号，交付时请核对入库批号。'}],issues:[]},
            {name:'qinzhe',rows:[{id:'opaque-locator',label:'生产工序信息.质量编号',value:'LIVE-' + n,
              sourceLocation:{instance:'rc-lookup',row:'4',partFields:['零件编号']}}],issues:[]}
          ]};
        if (n === 2) {
          result.domains[0].rows = [];
          result.domains[1] = {name:'kfu', unavailable:true, rows:[], issues:['本次读取失败。']};
          const base = result.domains[2].rows[0];
          result.domains[2].rows.push(...['OTHER-QA',null,'',base.value].map((value,i) => ({...base,id:'extra-' + i,value})));
        }
      } else {
        failures.push('Unexpected single-part lookup request ' + path);
        return route.fulfill({status:400,json:{error:'隔离用例出现额外请求。'}});
      }
    } else if (path === '/api/status') result = { mode: 'isolated', writeEnabled, systems: names };
    else if (path === '/api/operations') result = { operations: [op, otherOp].filter(Boolean) };
    else if (path === '/api/lookup' && body?.part === part) result = { part, domains, salesReference };
    else if (path === '/api/lookup' && body?.part === otherPart) result = { part: otherPart, domains };
    else if (path === '/api/preview' && body?.part === part && body?.target === target) {
      op = {
        id: 'ui-test', part, target, createdAt: '2026-12-10T10:00:00Z', status: 'preview',
        domains: domains.map(domain => ({ ...domain, status: 'pending' }))
      };
      if (!readerConfigured) op.certificateChecks = deferredChecks();
      result = op;
    } else if (path === '/api/operations/ui-test/check-export') {
      exportRequests.push(body);
      const match = exportRequests.length === 1;
      if (match) await new Promise(resolve => { finishExport = resolve; startedExport(); });
      result = { exportQuality: match ? target : 'OLD', databaseQuality: target, target, matchesTarget: match,
        message: match ? '本次导出右码与目标一致。' : '本次导出右码仍为旧号。' };
    } else if (path === '/api/operations/ui-test/record-export') {
      recordRequests.push(body);
      if (rejectRecord) {
        rejectRecord = false;
        return route.fulfill({ status:409, json:{error:'登记失败，组合码仍是旧号。'} });
      }
      const evidence = { instance:body.instance, directory:body.directory, component:'DRAW', part, quality:target,
        operator:'隔离登记员', checkedAt:'2026-12-11T04:50:00Z', ordinaryPictureId:'P9', qualityPictureId:'P26',
        images:[{role:'普通零件码',fileName:'ordinary.png',sha256:'2'.repeat(64)}, {role:'合格证组合码',fileName:'quality.png',sha256:'3'.repeat(64)}] };
      op.manualExports = [...(op.manualExports || []).filter(item => item.instance !== body.instance), evidence];
      result = op;
    } else if (path === '/api/operations/ui-test/manual-complete') {
      completeRequests.push(body);
      if (completeRequests.length === 1) {
        op.manualExports = op.manualExports.filter(entry => entry.instance !== 'RC-02');
        return route.fulfill({status:409,json:{error:'末次重扫失败，请重新登记 RC-02。'}});
      }
      op.status = 'complete';
      op.manualVerification = {method:'client_export',operator:'隔离核验员',at:'2026-12-11T05:11:00Z',confirmedFresh:true,
        certificates:op.manualExports.map(e => ({...e, registeredBy:e.operator,registeredAt:e.checkedAt,operator:'隔离核验员',ordinaryPart:e.part})),
        domains:op.domains.map(domain => ({name:domain.name,rows:domain.rows.length}))};
      result = op;
    } else if (path === '/api/operations/ui-test/execute' && op.sqlVerifiedAt) {
      certificateReads++;
      if (!readerConfigured) {
        op.status = 'certificate_pending';
        op.certificateChecks = deferredChecks();
      } else if (certificateReads === 1) {
        op.status = 'partial';
        op.domains[1].status = 'failed';
        op.domains[1].error = '重读时 KFU 暂时不可用。';
      } else {
        op.domains[1].status = 'complete';
        delete op.domains[1].error;
        op.certificateChecks = certificates.map(c => ({
          ...c, read: true, quality: target, verified: true, message: '合格证右码核验通过。'
        }));
        op.status = 'complete';
      }
      result = op;
    } else if (path === '/api/operations/ui-test/execute') {
      attempts++;
      op.status = attempts === 1 ? 'partial' : 'certificate_pending';
      if (op.status === 'certificate_pending') {
        op.sqlVerifiedAt = '2026-12-10T10:01:00Z';
        op.certificateChecks = [
          { ...certificates[0], read: true, verified: false, message: '右码仍显示旧值。' },
          { ...certificates[1], read: true, verified: true, quality: target },
          { ...certificates[2], read: true, verified: false, quality: '' },
          { id: certificates[3].id, rcId: 'RC-04', component: 'DRAW', read: false, verified: false }
        ];
        if (!readerConfigured) op.certificateChecks = deferredChecks();
      }
      op.domains = domains.map((domain, i) => {
        const done = attempts > 1 || i === 0;
        return {
          ...domain, status: done ? 'complete' : 'failed',
          after: done ? domain.rows.map(row => ({ ...row, value: target,
            ...(typeof row.prefix === 'string' ? { storedValue: row.prefix + target } : {}) })) : [],
          error: done ? '' : '隔离测试故障'
        };
      });
      result = op;
    } else if (path === '/api/operations/ui-test') result = op;
    else if (path === '/api/operations/ui-other') result = otherOp;
    else return route.fulfill({ status: 400, json: { error: 'Unexpected route' } });
    return route.fulfill({ json: result });
  });
  try {
    await page.reload();
    const assert = (value, message) => { if (!value) throw new Error(message); };
    await page.getByText('本机隔离演示').waitFor();
    assert(await page.evaluate(() => navigator.userAgent.includes('Edg/')), 'Expected Edge');
    const geometry = await page.evaluate(() => ({
      width: innerWidth, height: innerHeight, clientWidth: document.documentElement.clientWidth,
      scrollWidth: document.documentElement.scrollWidth,
      scale: visualViewport.scale
    }));
    assert(geometry.width === 1699 && geometry.height === 828 && geometry.scrollWidth === geometry.clientWidth && geometry.scale === 1, 'Incorrect desktop geometry');
    assert(await page.getByLabel('勤哲零件编号').inputValue() === part, 'Missing isolated fixture');
    await page.getByRole('button', { name: '查询批次', exact: true }).click();
    await page.getByText('qinzhe 测试单据').waitFor();
    const origin = page.locator('.record-origin');
    await origin.getByText('表单 rc-lab · 第 4 行', {exact:true}).click();
    await origin.getByText('匹配零件的字段　U8零件编号').waitFor();
    await origin.getByText('qinzhe-1', {exact:true}).waitFor();
    await page.getByText('u8-1', {exact:true}).waitFor();
    await page.getByText('测试单据已有批号。').waitFor();
    await page.getByText('归档检验副本（2 条）').waitFor();
    await page.getByText('DRAW-UI-TEST-OLD', { exact: true }).waitFor();
    assert(await page.locator('.domain').last().locator('.domain-counts').innerText() === '字段明细 1 条', 'Lookup presents an adjustment scope');
    await page.getByRole('heading', { name: '关联的产品合格证' }).waitFor();
    await page.getByRole('heading', { name: '销售订单来源（只读）' }).waitFor();
    const sales = page.locator('.sales-source');
    for (const value of ['SO-001（第 2 行）', '7001', 'COMPONENT', 'SALES-QA']) await sales.getByText(value, { exact: true }).waitFor();
    assert(await sales.evaluate(section => section.scrollWidth === section.clientWidth &&
      document.documentElement.scrollWidth === document.documentElement.clientWidth), 'Sales source overflows desktop');
    assert(await page.getByLabel('新质量编号').inputValue() === '' && !await page.locator('.history-item').count(),
      'A lookup with a different sales quality number created work or supplied a target');
    for (const [status, message] of [['unlinked', '未关联销售明细。'], ['unavailable', '暂未取得销售来源。'], ['ambiguous', '销售来源未能唯一确定。']]) {
      salesReference = { status };
      await page.locator('#lookup-button').click();
      await sales.getByText(message).waitFor();
      assert(!await page.locator('.domain-note.issue').count(), 'Sales reference status treated as an adjustment issue');
    }
    salesReference = linkedSales;
    await page.locator('#lookup-button').click();
    await sales.getByText('SALES-QA').waitFor();
    await page.getByLabel('新质量编号').fill(target);
    await page.getByRole('button', { name: '预览调整' }).click();
    await page.getByRole('heading', { name: '调整单据' }).waitFor();
    assert(!await page.locator('#export-form').isVisible(), 'Preview shows export checking');
    assert(!await sales.count() && !await page.getByText('SALES-QA', { exact: true }).count(), 'Sales reference leaked into a preview');
    assert(await page.locator('.domain').last().locator('.adjustments td:nth-child(3)').textContent() === 'DRAW-' + target, 'Composite field preview lost its prefix');
    await page.locator('.findings').getByText('未核实的检验线索（1 条）').waitFor();
    await page.locator('.certificate-plan').getByText('RC-01', { exact: true }).waitFor();
    await page.locator('.preserved').getByText('归档时保留原值。', { exact: false }).waitFor();
    await page.getByLabel('勤哲零件编号').fill(otherPart);
    assert(await page.getByRole('button', { name: '确认执行' }).isDisabled(), 'Edited part must invalidate confirmation');
    assert(await page.locator('#refresh-operation').isDisabled() && await page.locator('#requery').isDisabled(), 'Historical controls can overwrite the edited part');
    await page.locator('#lookup-button').click();
    await page.getByRole('heading', { name: '关联记录' }).waitFor();
    await page.locator('#preview-form').waitFor();
    assert(await page.getByLabel('勤哲零件编号').inputValue() === otherPart && await page.getByLabel('新质量编号').inputValue() === '',
      'Previous operation survived switching to a different part');
    assert(!await sales.count() && !await page.locator('#execute-button').isVisible(), 'Previous sales source or operation leaked into new part');
    await page.locator('.history-item').first().click();
    await page.getByRole('heading', { name: '调整单据' }).waitFor();
    assert(!await sales.count() && !await page.getByText('SALES-QA', { exact: true }).count(), 'Historical operation shows an unrelated sales reference');
    await page.getByRole('button', { name: '确认执行' }).click();
    await page.getByRole('button', { name: '重试未完成的系统' }).waitFor();
    assert(await page.locator('#result-badge').textContent() === '部分完成', 'Partial completion not shown');
    await page.getByRole('button', { name: '重试未完成的系统' }).click();
    await page.locator('#result-badge').getByText('待核验合格证').waitFor();
    const exportForm = page.locator('#export-form');
    const exportSelect = page.getByLabel('合格证表单标识', { exact: true });
    const exportPath = page.getByLabel('本机导出目录', { exact: true });
    const exportButton = page.getByRole('button', { name: '核对本次导出' });
    const exportResult = page.locator('#export-result');
    await exportForm.waitFor();
    assert(await exportSelect.locator('option').count() === certificates.length + 1, 'Missing certificate selection');
    await exportPath.fill(exportDirectory);
    assert(await exportButton.isDisabled(), 'Multiple certificates must require a selection');
    await exportSelect.selectOption('RC-02');
    await page.getByLabel('勤哲零件编号').fill(otherPart);
    assert(await exportButton.isDisabled() && await exportSelect.isDisabled() && await exportPath.isDisabled(), 'Cross-part export checking is enabled');
    await page.getByLabel('勤哲零件编号').fill(part);
    await exportButton.click();
    await exportStarted;
    assert(await exportButton.isDisabled() && await exportSelect.isDisabled() && await exportPath.isDisabled(), 'Repeated export checking is enabled during a request');
    finishExport();
    await exportResult.getByText('本次导出右码与目标一致。').waitFor();
    assert(await page.locator('#result-badge').textContent() === '待核验合格证', 'Export match completed the operation');
    assert(JSON.stringify(await exportResult.locator('td').allTextContents()) === JSON.stringify([target,target,target,'已确认一致']), 'Export result field mapping mismatch');
    assert(JSON.stringify(exportRequests[0]) === JSON.stringify({ instance:'RC-02', directory:exportDirectory }), 'Incorrect export request');
    await page.locator('#refresh-operation').click();
    await page.locator('#refresh-operation:enabled').waitFor();
    assert(await exportPath.inputValue() === exportDirectory && await exportSelect.inputValue() === 'RC-02' &&
      await exportResult.isVisible(), 'Refreshing the same operation lost its export draft or result');
    await exportSelect.selectOption('RC-03');
    assert(!await exportResult.isVisible(), 'Stale result remained after selecting a different certificate');
    await exportButton.click();
    await exportResult.getByText('本次导出右码仍为旧号。').waitFor();
    assert(await exportResult.getByRole('cell', { name:'未确认一致', exact:true }).isVisible(), 'Mismatch not displayed');
    assert(await exportResult.evaluate(box => box.scrollWidth === box.clientWidth && document.documentElement.scrollWidth === document.documentElement.clientWidth), 'Export results overflow desktop');
    otherOp = {...op, id:'ui-other', target:'OTHER-TARGET'};
    await page.locator('#refresh-history').click();
    await page.locator('.history-item').filter({hasText:'OTHER-TARGET'}).click();
    await page.locator('#results-context').getByText('ui-other', {exact:false}).waitFor();
    await exportForm.waitFor();
    assert(await exportPath.inputValue() === '' && !await exportResult.isVisible(), 'Another operation inherited export evidence or directory');
    delete otherOp.sqlVerifiedAt;
    await page.locator('#refresh-operation').click();
    await exportForm.waitFor({state:'hidden'});
    await page.locator('.history-item').first().click();
    await page.locator('#results-context').getByText('ui-test', {exact:false}).waitFor();
    await page.locator('.certificate-checks').getByText('右码仍显示旧值。').waitFor();
    const checked = page.locator('.certificate-checks');
    const qualityCell = rcId => checked.getByRole('row').filter({ has: page.getByText(rcId, { exact: true }) }).getByRole('cell').nth(2);
    await checked.getByRole('columnheader', { name: '右码实读质量编号' }).waitFor();
    for (const [rcId, expected] of [['RC-01', 'UI-TEST-OLD'], ['RC-02', target], ['RC-03', '空字符串'], ['RC-04', '未读到']]) {
      assert(await qualityCell(rcId).innerText() === expected, 'Incorrect decoded quality for ' + rcId);
    }
    assert(await page.evaluate(() => document.documentElement.scrollWidth === document.documentElement.clientWidth), 'Verification table overflows the desktop');
    assert(!await page.getByRole('button', { name: '重试未完成的系统' }).isVisible(), 'Certificate verification offers a domain write');
    writeEnabled = false;
    await page.reload();
    await page.getByText('只读', { exact: true }).waitFor();
    await page.locator('.history-item').first().click();
    const reread = page.getByRole('button', { name: '重新读取合格证' });
    await reread.click();
    await page.locator('#result-badge').getByText('部分完成').waitFor();
    await page.getByText('重读时 KFU 暂时不可用。').waitFor();
    await page.reload();
    await page.getByText('只读', { exact: true }).waitFor();
    await page.locator('.history-item').first().click();
    assert(await reread.isEnabled(), 'Historical domain-read failure cannot recover in read-only mode');
    assert(!await page.getByRole('button', { name: '重试未完成的系统' }).isVisible(), 'Read failure offers another write');
    await page.getByLabel('勤哲零件编号').fill('SC90000000011');
    assert(await reread.isDisabled(), 'Read-only verification enabled for a different part');
    await page.getByLabel('勤哲零件编号').fill(part);
    await reread.click();
    await page.locator('#result-badge').getByText('已完成').waitFor();
    assert(!await exportForm.isVisible(), 'Completed operation shows export checking');
    for (const c of certificates) assert(await qualityCell(c.rcId).innerText() === target, 'Missing final readback for ' + c.rcId);
    assert(attempts === 2 && certificateReads === 2, 'Unexpected domain writes or verification count');
    assert(await page.locator('.adjustments td:nth-child(4)').allTextContents().then(values =>
      values.length === 3 && values[0] === target && values[1] === target && values[2] === 'DRAW-' + target), 'Missing complete stored values after domain readback');
    await page.reload();
    await page.locator('.history-item').first().click();
    await page.locator('#result-badge').getByText('已完成').waitFor();
    assert(!await page.locator('#execute-button').isVisible(), 'Completed operation offers execution or verification');
    op.status = 'partial';
    op.domains[2].status = 'conflict';
    op.domains[2].error = '预览后记录已变化。';
    await page.getByRole('button', { name: '刷新单据' }).click();
    await page.getByText('预览后记录已变化。').waitFor();
    assert(!await page.locator('#execute-button').isVisible(), 'Historical domain conflict offers a write or certificate verification');
    assert(await page.getByRole('button', { name: '重新查询批次' }).isVisible(), 'Missing requery action after domain conflict');
    op.status = 'conflict';
    op.domains[2].status = 'complete';
    delete op.domains[2].error;
    await page.getByRole('button', { name: '刷新单据' }).click();
    await page.locator('#result-badge').getByText('数据有变化').waitFor();
    assert(!await page.locator('#execute-button').isVisible(), 'Top-level conflict offers a write or certificate verification');
    await page.getByRole('button', { name: '重新查询批次' }).click();
    await page.getByRole('heading', { name: '关联记录' }).waitFor();
    await page.reload();
    await page.getByText('只读', { exact: true }).waitFor();
    await page.getByRole('button', { name: '查询批次', exact: true }).click();
    await page.getByLabel('新质量编号').fill(target);
    await page.getByRole('button', { name: '预览调整' }).click();
    await page.getByRole('button', { name: '确认执行' }).waitFor();
    assert(await page.getByRole('button', { name: '确认执行' }).isDisabled(), 'Read-only execution is enabled');
    readerConfigured = false;
    writeEnabled = true;
    await page.reload();
    await page.getByRole('button', { name: '查询批次', exact: true }).click();
    await page.getByLabel('新质量编号').fill(target);
    await page.getByRole('button', { name: '预览调整' }).click();
    await page.locator('#result-badge').getByText('待确认').waitFor();
    const summary = await page.locator('#operation-summary').innerText();
    assert(summary.includes('4 张在办合格证的源图未实读') && summary.includes('在办合格证的质量编号将一并调整') &&
      summary.includes('待核验合格证'), 'Missing deferred scope or pending status before confirmation');
    assert(await page.locator('.certificate-checks').getByText('延后核验', { exact: true }).count() === 4, 'Deferred checks not displayed');
    await page.getByRole('button', { name: '确认执行' }).click();
    await page.locator('#result-badge').getByText('待核验合格证').waitFor();
    await page.getByRole('button', { name: '重新读取合格证' }).click();
    await page.locator('#refresh-operation:enabled').waitFor();
    assert(await page.locator('#result-badge').textContent() === '待核验合格证' && attempts === 3,
      'Unverified certificates completed the operation or resubmitted domain writes');
    op.status = 'blocked';
    delete op.sqlVerifiedAt;
    delete op.certificateChecks;
    op.domains[2].issues = ['缺少合格证读取配置。'];
    await page.reload();
    await page.locator('.history-item').first().click();
    await page.locator('#result-badge').getByText('已阻止').waitFor();
    await page.getByText('缺少合格证读取配置。').waitFor();
    assert(!await page.getByRole('button', { name: '确认执行' }).isVisible(), 'Blocked preview offers execution');
    readerConfigured = true;
    domains[0].rows[0].value = target;
    domains[1].rows[0].value = target.toLowerCase();
    domains[1].rows.push({ id: 'kfu-2', label: '空值', value: null }, { id: 'kfu-3', label: '尾空格', value: target + ' ' });
    domains[2].rows.push({ id: 'qinzhe-2', label: '已达目标的组合字段', value: target, prefix: 'DRAW-', storedValue: 'DRAW-' + target });
    await page.locator('#lookup-button').click();
    await page.locator('#preview-form').waitFor();
    assert(!await page.getByText('预览时预计改写', { exact: false }).count(), 'Lookup shows estimated writes');
    await page.getByLabel('新质量编号').fill(target);
    await page.getByRole('button', { name: '预览调整' }).click();
    await page.locator('#result-badge').getByText('待确认').waitFor();
    const estimates = [
      '预览时预计改写 0 条，已有 1 条达到目标（仅核对）',
      '预览时预计改写 3 条，已有 0 条达到目标（仅核对）',
      '预览时预计改写 1 条，已有 1 条达到目标（仅核对）'
    ];
    const countLines = page.locator('.domain .domain-counts > span:first-child');
    const previewCounts = await countLines.allTextContents();
    assert(JSON.stringify(previewCounts) === JSON.stringify(estimates), 'Per-domain estimates must compare raw quality values strictly');
    assert(await page.locator('.domain-heading').evaluateAll(headers => headers.every(header => header.scrollWidth <= header.clientWidth)),
      'Preview estimate overflows a domain header');
    op.status = 'complete';
    for (const domain of op.domains) {
      domain.status = 'complete';
      domain.after = domain.rows.map(row => ({ ...row, value: target, ...(row.prefix ? {storedValue:row.prefix + target} : {}) }));
    }
    await page.reload();
    await page.locator('.history-item').first().click();
    await page.locator('#result-badge').getByText('已完成').waitFor();
    assert(JSON.stringify(await countLines.allTextContents()) === JSON.stringify(estimates), 'Historic estimates used readback or inferred actual writes');
    assert(!await page.locator('.manual-audit').count(), 'Legacy completion implies a manual attestation');
    op.status = 'certificate_pending';
    op.sqlVerifiedAt = '2026-12-11T04:30:00Z';
    op.certificateChecks = deferredChecks();
    writeEnabled = false;
    await page.reload();
    await page.getByText('只读', {exact:true}).waitFor();
    await page.locator('.history-item').first().click();
    const record = page.locator('#record-export');
    const finalize = page.locator('#manual-complete');
    const confirm = page.getByLabel('我确认已在改号后从在办原表重新导出全部合格证', {exact:true});
    const progress = page.locator('#manual-progress');
    const feedback = page.locator('#manual-feedback');
    await progress.getByText('0 / 4 张', {exact:false}).waitFor();
    await exportPath.fill(exportDirectory);
    await exportSelect.selectOption('RC-01');
    assert(await confirm.isDisabled() && await finalize.isDisabled(), 'Unregistered evidence allows completion');
    await page.getByLabel('勤哲零件编号').fill(otherPart);
    assert(await record.isDisabled(), 'Edited part permits evidence registration');
    await page.getByLabel('勤哲零件编号').fill(part);
    await record.click();
    await feedback.getByText('登记失败，组合码仍是旧号。').waitFor();
    assert(await exportPath.inputValue() === exportDirectory && await record.isEnabled(), 'Failed registration lost the retry path');
    for (const [i, cert] of certificates.entries()) {
      await exportSelect.selectOption(cert.rcId);
      await record.click();
      await progress.getByText((i+1) + ' / 4 张', {exact:false}).waitFor();
      assert(JSON.stringify(recordRequests.at(-1)) === JSON.stringify({instance:cert.rcId, directory:exportDirectory}), 'Incorrect registration body');
      assert(await finalize.isDisabled(), 'Registration acknowledged freshness or completed the operation');
    }
    const firstDraft = progress.locator('details').first();
    await firstDraft.locator('summary').click();
    assert(await firstDraft.getByRole('link').count() === 2, 'Registered dual-code images have no evidence links');
    assert(await confirm.isEnabled() && !await confirm.isChecked(), 'Final attestation is preselected or blocked in read-only mode');
    await confirm.check();
    await page.getByLabel('勤哲零件编号').fill(otherPart);
    assert(await finalize.isDisabled() && !await confirm.isChecked(), 'Edited part kept an active manual confirmation');
    await page.getByLabel('勤哲零件编号').fill(part);
    await confirm.check();
    await finalize.click();
    await feedback.getByText('末次重扫失败，请重新登记 RC-02。').waitFor();
    await progress.getByText('3 / 4 张', {exact:false}).waitFor();
    assert(await page.locator('#result-badge').innerText() === '待核验合格证' && await finalize.isDisabled() && !await confirm.isChecked(),
      'Failed final scan closed the operation or silently reused the attestation');
    await exportSelect.selectOption('RC-02');
    await record.click();
    await progress.getByText('4 / 4 张', {exact:false}).waitFor();
    await confirm.check();
    await finalize.click();
    await page.locator('#result-badge').getByText('已完成').waitFor();
    assert(!await exportForm.isVisible() && completeRequests.length === 2 && completeRequests.every(body => JSON.stringify(body) === '{"confirmedFresh":true}'),
      'Completion action or payload mismatch');
    await page.reload();
    await page.locator('.history-item').first().click();
    const audit = page.locator('.manual-audit');
    await audit.getByRole('heading', {name:'人工核验办结记录'}).waitFor();
    assert((await audit.innerText()).includes('隔离核验员') && (await audit.innerText()).includes('办结时间') && await audit.locator('details').count() === 4,
      'Historical manual verification missing attestation, operator, time, or certificates');
    assert((await audit.innerText()).includes('用友 U8 1 条　·　KFU 3 条　·　勤哲 2 条'), 'Manual readback counts incorrect');
    assert(!await page.locator('.certificate-checks').count(), 'Old deferred results presented as final verification');
    const entry = audit.locator('details').first();
    await entry.locator('summary').click();
    const entryText = await entry.innerText();
    for (const needed of [part,target,'DRAW','隔离登记员','P9','P26',exportDirectory,'普通零件码','合格证组合码','2'.repeat(64),'3'.repeat(64)]) {
      assert(entryText.includes(needed), 'Missing historical evidence: ' + needed);
    }
    for (const [filename, digit] of [['ordinary.png','2'],['quality.png','3']]) {
      const link = entry.getByRole('link', {name:filename});
      assert(await link.getAttribute('href') === '/api/operations/ui-test/evidence/' + digit.repeat(64) &&
        await link.getAttribute('target') === '_blank', 'Incorrect protected PNG link');
    }
    assert(await audit.evaluate(node => node.scrollWidth === node.clientWidth && document.documentElement.scrollWidth === document.documentElement.clientWidth),
      'Manual evidence overflows desktop viewport');
    viewerMode = true;
    await page.reload();
    await page.getByText('正式只读', {exact:true}).waitFor();
    await page.locator('#query-time').waitFor();
    const sc = page.getByLabel('勤哲零件编号');
    const recordedCalls = () => viewerCalls.map(call => call.path).join(',');
    assert(await sc.getAttribute('readonly') !== null && await sc.inputValue() === otherPart, 'Single-part viewer did not lock the configured part');
    assert(recordedCalls() === '/api/status,/api/lookup' && viewerCalls[1].body.part === otherPart, 'Unexpected automatic lookup or management call');
    assert(!await page.locator('.history-panel').isVisible() && !await page.locator('#preview-form').isVisible() &&
      !await page.locator('#operation-actions').isVisible() && !await exportForm.isVisible(), 'Viewer exposed case-management controls');
    assert(await page.locator('#query-time').getAttribute('datetime') === '2026-12-11T05:30:01Z', 'Missing query completion time');
    assert(await page.locator('.sales-source').isVisible(), 'Single-part viewer lost the read-only sales reference');
    const highlights = page.locator('.lookup-qualities dd');
    assert((await highlights.allInnerTexts()).join('|') === 'LIVE-1|LIVE-1|LIVE-1' &&
      await page.locator('.lookup-qualities').evaluate(node => node.getBoundingClientRect().bottom <= innerHeight),
      'All three current qualities must appear together on the initial screen');
    const viewerRows = page.locator('.adjustments tbody tr');
    const visibleRows = await viewerRows.allInnerTexts();
    assert(visibleRows.length === 3 && visibleRows[0].includes('dbo.mom_orderdetail.Define29') && visibleRows[0].includes('第 1 行') &&
      visibleRows[1].includes('dbo.momorderdetail.质量编号') && visibleRows[1].includes('接口行 27') &&
      visibleRows[2].includes('生产工序信息.质量编号') && visibleRows[2].includes('表单 rc-lookup · 第 4 行'), 'Physical fields or source row locators missing');
    assert(await page.getByRole('columnheader', {name:'来源表 / 字段'}).count() === 3, 'Lookup source headers incomplete');
    assert(await viewerRows.last().locator('summary').evaluate(node => node.getBoundingClientRect().bottom <= innerHeight), 'First Qinzhe locator is below desktop viewport');
    const rereadPart = page.getByRole('button', {name:'重新实时查询'});
    await rereadPart.click();
    await highlights.last().getByText('LIVE-2', {exact:true}).waitFor();
    assert(await highlights.nth(0).innerText() === '未查到关联字段' && await highlights.nth(1).innerText() === '本次未能读取' &&
      JSON.stringify(await highlights.nth(2).locator('span').allTextContents()) === JSON.stringify(['LIVE-2','OTHER-QA','未填写','空字符串']),
      'Value comparison conflates different qualities, null, empty, no data, or unavailable reads');
    assert(await page.locator('#query-time').getAttribute('datetime') === '2026-12-11T05:30:02Z', 'Live refresh kept an old time');
    wrongViewerPart = true;
    await rereadPart.click();
    await page.locator('#feedback').getByText('返回结果的零件编号与本次查询不一致。').waitFor();
    assert(!await page.locator('#query-time').isVisible() && !await viewerRows.count(), 'Wrong-part response displayed as current');
    wrongViewerPart = false;
    await rereadPart.click();
    await viewerRows.first().getByText('LIVE-4', {exact:true}).waitFor();
    assert(recordedCalls() === '/api/status,/api/lookup,/api/lookup,/api/lookup,/api/lookup' && viewerCalls.slice(1).every(call => call.body.part === otherPart),
      'Single-part viewer changed its query or accessed operation history');
    assert(await page.evaluate(() => document.documentElement.scrollWidth === innerWidth && visualViewport.scale === 1),
      'Read-only lookup overflows the desktop viewport');
    allowPartSelection = true;
    viewerCalls.length = 0;
    await page.reload();
    await page.getByRole('heading', {name:'关联记录 · ' + otherPart}).waitFor();
    assert(await sc.isEditable() && await sc.inputValue() === otherPart && recordedCalls() === '/api/status,/api/lookup',
      'Selectable lookup failed to auto-load the initial part exactly once');
    await sc.fill(part);
    assert(!await page.locator('#query-time').isVisible() && !await viewerRows.count() && !await page.locator('.sales-source').count() &&
      !await page.locator('.lookup-qualities').count(), 'Editing a part number retained old lookup output');
    let resumeLookup;
    viewerDelay = new Promise(resolve => { resumeLookup = resolve; });
    const newPartRequest = page.waitForRequest(request => request.url().endsWith('/api/lookup') && request.postDataJSON().part === part);
    await sc.press('Enter');
    await newPartRequest;
    await page.getByText('正在读取 ' + part + ' 的销售来源和三库明细…').waitFor();
    assert(await sc.isDisabled() && await page.locator('#lookup-button').isDisabled(), 'In-flight lookup allowed switching parts');
    await page.locator('#lookup-form').evaluate(form => form.requestSubmit());
    resumeLookup();
    viewerDelay = null;
    await page.getByRole('heading', {name:'关联记录 · ' + part}).waitFor();
    for (const label of ['产品制造大纲流转卡_主表.类别质量编号','单工序检验_主表.类别质量编号','表单 RC-TRAVELER · 第 1 行','表单 RC-INSPECTION · 第 2 行']) {
      await viewerRows.getByText(label,{exact:true}).waitFor();
    }
    assert((await highlights.nth(2).locator('span').allTextContents()).join('|') === 'ASSEMBLED-QA|INSPECTED-QA' &&
      recordedCalls() === '/api/status,/api/lookup,/api/lookup', 'Wrong source quality or duplicate request after Enter');
    wrongViewerPart = true;
    await page.locator('#lookup-button').click();
    await page.locator('#feedback').getByText('返回结果的零件编号与本次查询不一致。').waitFor();
    assert(!await viewerRows.count() && !await page.locator('#query-time').isVisible(), 'Mismatched server result rendered');
    wrongViewerPart = false;
    const callsBeforeInvalid = viewerCalls.length;
    for (const invalid of ['SC','sc90000000013',part + ' ' + otherPart,'SC' + '1'.repeat(127)]) {
      await sc.fill(invalid);
      assert(!await page.locator('#feedback').isVisible(), 'Previous lookup error retained while editing another number');
      await sc.press('Enter');
      await page.locator('#feedback').getByText('请输入一个完整的 SC 零件编号，SC 后仅可填写数字。').waitFor();
    }
    assert(viewerCalls.length === callsBeforeInvalid, 'Invalid lookup contacted the server');
    await sc.fill(noMatch);
    await sc.press('Enter');
    await page.getByRole('heading', {name:'关联记录 · ' + noMatch}).waitFor();
    assert(!await viewerRows.count() && await page.getByText('未查到关联字段', {exact:true}).count() === 3 && await page.locator('#query-time').isVisible(),
      'Missing-part lookup retained old domain values');
    await sc.fill(otherPart);
    await page.locator('#lookup-button').click();
    await page.getByRole('heading', {name:'关联记录 · ' + otherPart}).waitFor();
    assert(await viewerRows.count() === 3 && await sc.isEditable() && !await page.locator('.history-panel').isVisible() &&
      !await page.locator('#preview-form').isVisible() && !await page.locator('#operation-actions').isVisible() && !await exportForm.isVisible(),
      'Requery did not restore the selected part or exposed case-management controls');
    const lookedUp = viewerCalls.filter(call => call.path === '/api/lookup').map(call => call.body.part);
    assert(JSON.stringify(lookedUp) === JSON.stringify([otherPart,part,part,noMatch,otherPart]) &&
      viewerCalls.every(call => ['/api/status','/api/lookup'].includes(call.path)), 'Unexpected management request or selected-part traffic');
    assert(!failures.length, failures.join('\n'));
    return { geometry, partialAndRetry: true, historicalReadback: true, conflictRequery: true, readOnlyPreview: true,
      certificatePending: true, readOnlyCertificateRetry: true, historicalReadFailureRecovered: true,
      perCertificateDecodedQuality: true, missingReaderDeferred: true, historicalBlocked: true,
      salesReferenceLookupOnly: true, editedPartProtected: true, perDomainPreviewEstimates: true, exportEvidenceOnly: true,
      manualRegistration:true, manualAttestation:true, historicalManualEvidence:true, singlePartReadOnlyView:true, selectablePartReadOnlyView:true, browserErrors: failures };
  } finally {
    await page.unroute('**/api/**');
  }
})
