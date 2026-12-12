'use strict';

// Qinzhe matches the SC across accounts. These rows are references only,
// separate from the rows selected for a change in account 333.
const kfuCheckUI = (() => {
  const columns = [
    ['account','账套号'],['storedPart','零件编号'],['value','质量编号'],['orderCode','生产订单号'],
    ['interfaceId','KFU 接口行 ID'],['headerId','用友主单内码'],['detailId','用友明细内码'],
  ];
  const blocks = check => !!check && check.status !== 'unique';
  function render(check) {
    if (!check) return document.createDocumentFragment();
    const section = document.createElement('section');
    section.className = 'kfu-check';
    section.setAttribute('aria-label','KFU 跨账套查询');
    const rows = Array.isArray(check.rows) ? check.rows : [];
    if (!blocks(check)) {
      const account = rows[0]?.account;
      section.textContent = 'KFU 跨账套查询 · 同一零件编号仅 1 条记录' + (account ? '（账套 ' + account + '）' : '');
      return section;
    }
    section.classList.add('kfu-hold');
    const title = document.createElement('h3');
    title.textContent = check.status === 'multiple' ? 'KFU 跨账套查询 · 同一零件编号命中 ' + rows.length + ' 条记录，暂停改号' :
      check.status === 'missing' ? 'KFU 未查到该零件编号，暂停改号' : 'KFU 跨账套查询未完成，暂停改号';
    section.append(title);
    const note = document.createElement('p');
    note.textContent = check.status === 'multiple' ?
      '勤哲仅按零件编号提取质量编号，无法唯一确定来源。请核对下列明细，确认来源唯一后重新查询。' :
      '请核对零件编号及 KFU 读取权限后重新查询。';
    section.append(note);
    if (!rows.length) return section;
    const list = document.createElement('div');
    const table = document.createElement('table');
    table.setAttribute('aria-label','KFU 同编号生产订单明细');
    const head = table.createTHead().insertRow();
    for (const [,label] of columns) {
      const th = document.createElement('th');
      th.scope = 'col';
      th.textContent = label;
      head.append(th);
    }
    const body = table.createTBody();
    for (const item of rows) {
      const row = body.insertRow();
      for (const [key] of columns) {
        const value = item[key];
        row.insertCell().textContent = value === '' ? '空字符串' : value ?? '未填写';
      }
    }
    list.append(table);
    section.append(list);
    return section;
  }
  return {blocks,render};
})();
