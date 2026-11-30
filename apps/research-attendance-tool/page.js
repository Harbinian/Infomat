(() => {
  "use strict";

  const { department, dayTypeLabels, readWorkbook, calculateDay, formatTime } = globalThis.ResearchAttendance;
  const { defaultDayType, weekdayNumber, officialYears } = globalThis.ResearchAttendanceCalendar;
  const { createOrganizationFilter } = globalThis.ResearchAttendanceOrganization;
  const byId = id => document.getElementById(id);
  const fileInput = byId("input");
  const downloadButton = byId("download");
  const dateSettings = byId("date-settings");
  const tableWrap = byId("table-wrap");
  const dayDetail = byId("day-detail");
  const organizationSelect = byId("organization");
  const hosted = location.protocol !== "file:";
  const dayTypes = new Map();
  let source = null;
  let importing = false;
  let exporting = false;
  let rows = [];
  let directory = null;

  const statusLabels = { calculated: "已计算", review: "待核对", empty: "无打卡" };
  const labelFor = type => dayTypeLabels[type];
  const weekday = date => "日一二三四五六"[weekdayNumber(date)];
  const formatClock = seconds => formatTime(seconds).slice(0, 5);
  const sumHours = days => days.reduce((sum, day) => sum + (day.hours ?? 0), 0);
  const hasHours = days => days.some(day => day.hours !== null);
  const needsReview = row => row.days.some(day => day.status === "review");

  function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  function showError(message) {
    byId("file-error").textContent = message;
    byId("file-error").hidden = !message;
  }

  function updateScope() {
    byId("scope-name").textContent = organizationSelect.selectedOptions[0].textContent;
    if (source) recalculate();
  }

  async function loadDirectory() {
    fileInput.disabled = true;
    byId("organization-panel").hidden = false;
    byId("scope-name").textContent = "组织人员服务";
    const info = byId("organization-info");
    try {
      const response = await fetch("/api/research-attendance/directory", { cache: "no-store" });
      if (response.status === 401 || response.status === 403) {
        info.textContent = "请使用有目录访问权限的 MDM 账号登录后再导入。";
        byId("directory-link").hidden = false;
        return;
      }
      if (!response.ok) throw new Error("Directory unavailable");
      directory = createOrganizationFilter(await response.json(), department);
      organizationSelect.append(new Option("全部组织", ""));
      for (const unit of directory.options) organizationSelect.append(new Option(unit.label, unit.key));
      organizationSelect.append(new Option("未匹配组织", directory.unmatched));
      organizationSelect.value = directory.defaultKey;
      byId("organization-control").hidden = false;
      info.textContent = "按部门或办公室查看和下载。部门包含下级组织。";
      updateScope();
      fileInput.disabled = false;
    } catch {
      info.textContent = "暂时无法读取组织目录，请刷新本页重试。";
    }
  }

  function renderDates() {
    dateSettings.replaceChildren();
    const fallbackYears = [...new Set(source.dates.map(date => date.slice(0, 4)))]
      .filter(year => !officialYears.includes(year));
    const calendarInfo = byId("calendar-info");
    if (!source.dates.length) {
      calendarInfo.textContent = "未找到可预设日类型的日期。";
    } else if (fallbackYears.length) {
      calendarInfo.textContent = `已按日历预设，可逐日调整。${fallbackYears.join("、")} 年仅按星期预设。`;
    } else {
      calendarInfo.textContent = "已按周末和国务院办公厅放假调休安排预设。可逐日调整。";
    }
    for (const date of source.dates) {
      const row = element("div", undefined, "date-row");
      const label = element("label", date);
      label.htmlFor = `type-${date}`;
      label.append(element("span", `周${weekday(date)}`));
      const select = element("select");
      select.id = label.htmlFor;
      select.append(...Object.entries(dayTypeLabels).map(([value, text]) => new Option(text, value)));
      select.value = dayTypes.get(date);
      select.dataset.kind = select.value;
      select.addEventListener("change", () => {
        dayTypes.set(date, select.value);
        select.dataset.kind = select.value;
        recalculate();
      });
      row.append(label, select);
      dateSettings.append(row);
    }
  }

  function renderSourceIssues() {
    const { issueRows, duplicateCount } = source;
    byId("source-issues").hidden = !issueRows.length && !duplicateCount;
    byId("source-issues").open = false;
    const messages = [];
    if (issueRows.length) messages.push(`${issueRows.length} 条源记录待核对`);
    if (duplicateCount) messages.push(`${duplicateCount} 条重复打卡已合并`);
    byId("source-issue-count").textContent = messages.join(" · ");
    const items = issueRows.map(issue => element("li", `第 ${issue.row} 行 · ${issue.reason}`));
    if (duplicateCount) items.push(element("li", "同一胸卡号在同一天同一秒的多条打卡按一条参与计算。"));
    byId("source-issue-list").replaceChildren(...items);
  }

  function showDay(row, day) {
    byId("detail-title").textContent = `${row.name} · ${day.date}`;
    const hours = day.hours === null ? statusLabels[day.status] : `${day.hours.toFixed(1)} 小时`;
    byId("detail-status").textContent = `${labelFor(day.dayType)} · ${hours}。 ${day.reason}`;
    const countedTime = byId("detail-counted-time");
    countedTime.hidden = day.start === null;
    countedTime.textContent = day.start === null ? "" : `计时起止 ${formatClock(day.start)}–${formatClock(day.end)}`;
    byId("detail-punches").textContent = day.punches.map(formatTime).join("、") || "当天无打卡记录。";
    dayDetail.showModal();
  }

  function dayCell(row, day) {
    const cell = element("td", undefined, "day-cell");
    if (day.status === "empty") {
      cell.append(element("span", "无打卡", "no-punch"));
      return cell;
    }
    const caption = day.hours !== null ? day.hours.toFixed(1) : statusLabels[day.status];
    const button = element("button", caption, "day-button");
    button.type = "button";
    button.dataset.status = day.status;
    button.setAttribute("aria-label", `${row.name} ${day.date} ${caption}`);
    if (day.punches.length) {
      const first = formatClock(day.punches[0]);
      const last = formatClock(day.punches.at(-1));
      button.append(element("small", day.punches.length === 1 ? first : `${first}–${last}`));
    }
    button.addEventListener("click", () => showDay(row, day));
    cell.append(button);
    return cell;
  }

  function renderTable() {
    const visibleRows = byId("only-review").checked ? rows.filter(needsReview) : rows;
    byId("empty").hidden = visibleRows.length > 0;
    tableWrap.hidden = !visibleRows.length;
    if (!visibleRows.length) {
      tableWrap.replaceChildren();
      byId("empty").textContent = rows.length ? "当前没有待核对人员。" : "所选范围内没有打卡记录。";
      return;
    }
    const table = element("table");
    table.setAttribute("aria-label", "研发工时按人按日预览");
    const header = table.createTHead().insertRow();
    header.append(element("th", "姓名 / 胸卡号", "person"));
    for (const date of source.dates) {
      const head = element("th", `${date.slice(5)} 周${weekday(date)}`);
      const type = dayTypes.get(date);
      const note = element("span", labelFor(type), "column-note");
      note.dataset.kind = type ?? "";
      head.append(note);
      header.append(head);
    }
    header.append(element("th", "小计（h）"));
    for (const cell of header.cells) cell.scope = "col";

    const body = table.createTBody();
    for (const row of visibleRows) {
      const record = body.insertRow();
      const person = element("th", row.name, "person");
      person.scope = "row";
      person.append(element("small", directory ? `${row.badge} · ${row.group}` : row.badge));
      record.append(person, ...row.days.map(day => dayCell(row, day)));
      record.append(element("td", hasHours(row.days) ? sumHours(row.days).toFixed(1) : "—"));
    }
    const { scrollTop, scrollLeft } = tableWrap;
    tableWrap.replaceChildren(table);
    tableWrap.scrollTo(scrollLeft, scrollTop);
  }

  function refreshDownloadState() {
    const anyHours = rows.some(row => hasHours(row.days));
    const canExport = rows.length > 0 || (!organizationSelect.value && source.issueRows.length > 0);
    downloadButton.disabled = importing || exporting || !source.dates.length || !canExport;
    const note = byId("download-note");
    note.hidden = anyHours || !canExport;
    if (source.dates.length) note.textContent = "当前没有可计算的工时，可下载核对明细。";
    else note.textContent = "没有可用于计算的打卡日期。";
  }

  function recalculate() {
    rows = source.people.flatMap(person => {
      const organization = directory?.classify(person);
      if (organizationSelect.value && !organization?.keys.includes(organizationSelect.value)) return [];
      return [{ ...person, organization: organization?.label, days: source.dates.map(date =>
        calculateDay(person, date, dayTypes.get(date))) }];
    });
    const allDays = rows.flatMap(row => row.days);
    byId("people-count").textContent = new Set(rows.map(row => row.badge)).size;
    byId("punch-count").textContent = rows.reduce((sum, row) => sum + row.rawCount, 0);
    byId("total-hours").textContent = hasHours(allDays) ? `${sumHours(allDays).toFixed(1)} h` : "—";
    byId("review-count").textContent = allDays.filter(day => day.status === "review").length;
    refreshDownloadState();
    renderTable();
  }

  fileInput.addEventListener("change", async () => {
    const file = fileInput.files[0];
    if (!file || importing || exporting) return;
    importing = true;
    fileInput.disabled = true;
    dateSettings.querySelectorAll("select").forEach(select => { select.disabled = true; });
    downloadButton.disabled = true;
    showError("");
    const previousInfo = byId("file-info").textContent;
    byId("file-info").textContent = "正在读取考勤数据…";
    try {
      if (!/\.xlsx$/i.test(file.name)) throw new Error("请选择 .xlsx 文件。");
      const workbook = new ExcelJS.Workbook();
      try {
        await workbook.xlsx.load(await file.arrayBuffer());
      } catch {
        throw new Error("无法读取该 Excel 文件。请确认文件可以打开且未加密。");
      }
      const imported = readWorkbook(workbook, { allGroups: Boolean(directory) });
      if (!imported.dates.length && !imported.issueRows.length) throw new Error("工作表中没有考勤记录。");
      source = imported;
      dayTypes.clear();
      for (const date of source.dates) dayTypes.set(date, defaultDayType(date));
      byId("file-info").textContent = file.name;
      byId("only-review").checked = false;
      byId("review-filter").hidden = !source.people.length;
      byId("preview-period").textContent = source.dates.length
        ? `${source.dates[0]} 至 ${source.dates.at(-1)} · 工时单位为小时，点击日期单元格查看打卡详情。`
        : "未找到有效的打卡日期。";
      byId("totals").hidden = false;
      renderDates();
      renderSourceIssues();
      recalculate();
    } catch (error) {
      byId("file-info").textContent = previousInfo;
      showError(source ? `${error.message} 当前预览仍为上次导入的文件。` : error.message);
    } finally {
      importing = false;
      fileInput.disabled = false;
      dateSettings.querySelectorAll("select").forEach(select => { select.disabled = false; });
      fileInput.value = "";
      if (source) refreshDownloadState();
    }
  });

  function addSheet(workbook, name, columns) {
    const sheet = workbook.addWorksheet(name, { views: [{ state: "frozen", ySplit: 1 }] });
    sheet.columns = columns.map(([header, width, numFmt]) => ({
      header, width, style: numFmt ? { numFmt } : {},
    }));
    const header = sheet.getRow(1);
    header.font = { bold: true, color: { argb: "FFFFFFFF" } };
    header.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF07685E" } };
    return sheet;
  }

  downloadButton.addEventListener("click", async () => {
    if (downloadButton.disabled) return;
    exporting = true;
    fileInput.disabled = true;
    organizationSelect.disabled = true;
    dateSettings.querySelectorAll("select").forEach(select => { select.disabled = true; });
    downloadButton.textContent = "正在生成…";
    refreshDownloadState();
    showError("");
    try {
      const workbook = new ExcelJS.Workbook();
      const identityColumns = [
        ["胸卡号", 15], ["姓名", 18], ["所在组", 17],
        ["日期", 14, "yyyy-mm-dd"], ["日类型", 12], ["工时（小时）", 16, "0.0"],
      ];
      const calculated = addSheet(workbook, "工时统计", identityColumns);
      const audit = addSheet(workbook, "核对明细", [
        ...identityColumns, ["状态", 12], ["打卡时间", 43], ["计算或核对说明", 61],
        ["计时起点", 14], ["计时终点", 14],
        ...(directory ? [["目录归属", 42]] : []),
      ]);
      for (const row of rows) {
        for (const day of row.days) {
          const values = [row.badge, row.name, row.group, new Date(`${day.date}T00:00:00Z`), labelFor(day.dayType), day.hours];
          if (day.hours !== null) calculated.addRow(values);
          const start = day.start === null ? null : formatClock(day.start);
          const end = day.end === null ? null : formatClock(day.end);
          audit.addRow([...values, statusLabels[day.status], day.punches.map(formatTime).join("、"), day.reason, start, end,
            ...(directory ? [row.organization] : [])]);
        }
      }
      if (source.issueRows.length && !organizationSelect.value) {
        const issues = addSheet(workbook, "源数据异常", [["Excel 行号", 16], ["核对说明", 54]]);
        for (const issue of source.issueRows) issues.addRow([issue.row, issue.reason]);
      }
      for (const sheet of workbook.worksheets) {
        sheet.autoFilter = {
          from: { row: 1, column: 1 },
          to: { row: sheet.rowCount, column: sheet.columns.length },
        };
      }
      const bytes = await workbook.xlsx.writeBuffer();
      const url = URL.createObjectURL(new Blob([bytes], {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      }));
      const link = element("a");
      link.href = url;
      link.download = `研发工时核对表_${source.dates[0]}_${source.dates.at(-1)}.xlsx`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch {
      showError("工时核对表下载失败，请重试。");
    } finally {
      exporting = false;
      fileInput.disabled = false;
      organizationSelect.disabled = false;
      dateSettings.querySelectorAll("select").forEach(select => { select.disabled = false; });
      downloadButton.textContent = "下载工时核对表";
      refreshDownloadState();
    }
  });

  byId("only-review").addEventListener("change", renderTable);
  organizationSelect.addEventListener("change", updateScope);
  byId("close-detail").addEventListener("click", () => dayDetail.close());
  if (!globalThis.ExcelJS) {
    fileInput.disabled = true;
    showError("缺少 Excel 组件。请按使用说明完成 npm ci，再重新打开页面。");
  } else if (hosted) {
    loadDirectory();
  }
})();
