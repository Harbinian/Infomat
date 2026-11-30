(() => {
  "use strict";

  const department = "工程技术部";
  const sheetName = "刷脸记录";
  const dayTypeLabels = { workday: "工作日", holiday: "节假日" };
  const requiredHeaders = ["胸卡号", "姓名", "时间", "所在组"];
  const minute = 60;
  const halfHour = 30 * minute;
  const at = (hour, minutes = 0) => (hour * 60 + minutes) * minute;
  const startOfWork = at(8, 30);
  const startOfLunch = at(12);
  const endOfLunch = at(13);
  const startOfBreak = at(17);
  const endOfBreak = at(17, 30);
  const latePunchThreshold = at(20, 10);

  function sourceText(cell) {
    const value = cell.value;
    if (typeof value === "string") return value.trim();
    if (value?.richText) return value.richText.map(part => part.text).join("").trim();
    return "";
  }

  function readBadge(cell) {
    if (typeof cell.value === "number") {
      if (!Number.isSafeInteger(cell.value) || cell.value < 0 || cell.value >= 10 ** 15) return "";
      const badge = String(cell.value);
      return /^0+$/.test(cell.numFmt ?? "") ? badge.padStart(cell.numFmt.length, "0") : badge;
    }
    return sourceText(cell);
  }

  function parseTimestamp(cell) {
    const text = cell.value instanceof Date && Number.isFinite(cell.value.getTime())
      ? cell.value.toISOString().slice(0, 19)
      : sourceText(cell);
    const match = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(text);
    if (!match) return null;
    const [, year, month, day, hour, minuteText, second = "0"] = match;
    const date = [year, month.padStart(2, "0"), day.padStart(2, "0")].join("-");
    const calendarDate = new Date(`${date}T00:00:00Z`);
    if (Number.isNaN(calendarDate.getTime()) || calendarDate.toISOString().slice(0, 10) !== date
        || Number(hour) > 23 || Number(minuteText) > 59 || Number(second) > 59) return null;
    return { date, seconds: Number(hour) * 3600 + Number(minuteText) * 60 + Number(second) };
  }

  function readWorkbook(workbook, { allGroups = false } = {}) {
    const sheet = workbook.getWorksheet(sheetName);
    if (!sheet) throw new Error("找不到“刷脸记录”工作表。请选择刷脸打卡记录导出的 Excel 文件。");

    const columns = new Map();
    sheet.getRow(1).eachCell((cell, column) => {
      const label = sourceText(cell);
      if (!requiredHeaders.includes(label)) return;
      if (columns.has(label)) throw new Error(`第 1 行存在两个“${label}”列。`);
      columns.set(label, column);
    });
    const missing = requiredHeaders.filter(label => !columns.has(label));
    if (missing.length) throw new Error(`第 1 行缺少必需列（${missing.join("、")}）。`);

    const dates = new Set();
    const people = new Map();
    const groupsByBadge = new Map();
    const issueRows = [];
    let rawCount = 0;
    let duplicateCount = 0;
    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return;
      const [badgeCell, nameCell, timeCell, groupCell] = requiredHeaders.map(label => row.getCell(columns.get(label)));
      if ([badgeCell, nameCell, timeCell, groupCell].every(cell => cell.value === null)) return;
      const badge = readBadge(badgeCell);
      const name = sourceText(nameCell);
      const group = sourceText(groupCell);
      const stamp = parseTimestamp(timeCell);
      if (stamp) dates.add(stamp.date);
      if (!group) {
        issueRows.push({ row: rowNumber, reason: "所在组为空或无法读取" });
        return;
      }
      if (badge && stamp) {
        const datesByBadge = groupsByBadge.get(badge) ?? new Map();
        const groups = datesByBadge.get(stamp.date) ?? new Set();
        groups.add(group);
        datesByBadge.set(stamp.date, groups);
        groupsByBadge.set(badge, datesByBadge);
      }
      if (!allGroups && group !== department) return;
      if (!badge || !name || !stamp) {
        const missingValues = [!badge && "胸卡号", !name && "姓名", !stamp && "时间"].filter(Boolean);
        issueRows.push({ row: rowNumber, reason: `${missingValues.join("、")}为空或格式无效` });
        return;
      }
      rawCount += 1;
      const key = JSON.stringify([badge, group]);
      const person = people.get(key) ?? { badge, group, names: new Set(), days: new Map(), rawCount: 0 };
      people.set(key, person);
      person.rawCount += 1;
      person.names.add(name);
      const punches = person.days.get(stamp.date) ?? new Set();
      person.days.set(stamp.date, punches);
      if (punches.has(stamp.seconds)) duplicateCount += 1;
      punches.add(stamp.seconds);
    });

    const sortedPeople = [...people.values()].map(person => ({
      badge: person.badge,
      group: person.group,
      rawCount: person.rawCount,
      name: [...person.names].join(" / "),
      nameConflict: person.names.size > 1,
      otherGroupDates: new Set([...person.days.keys()]
        .filter(date => groupsByBadge.get(person.badge)?.get(date)?.size > 1)),
      days: new Map([...person.days].map(([date, punches]) => [date, [...punches].sort((a, b) => a - b)])),
    })).sort((a, b) => a.name.localeCompare(b.name, "zh-CN") || a.badge.localeCompare(b.badge, "zh-CN"));

    return { dates: [...dates].sort(), people: sortedPeople, rawCount, duplicateCount, issueRows };
  }

  function overlap(start, end, rangeStart, rangeEnd) {
    return Math.max(0, Math.min(end, rangeEnd) - Math.max(start, rangeStart));
  }

  function calculateDay(person, date, dayType) {
    const punches = person.days.get(date) ?? [];
    const first = punches[0];
    const last = punches.at(-1);
    const result = (status, reason, start = null, end = null, breakSeconds = 0) => ({
      date, dayType, punches, status, start, end,
      reason: start !== null && end <= start ? "打卡时间取整后没有可计工时。" : reason,
      hours: start === null ? null : Math.max(0, end - start - breakSeconds) / at(1),
    });
    if (person.nameConflict) return result("review", "同一胸卡号对应多个姓名，请核对源文件。");
    if (person.otherGroupDates.has(date)) {
      return result("review", "同一胸卡号当天存在其他所在组打卡，请核对人员归属。");
    }
    if (!punches.length) return result("empty", "当天无打卡记录。");
    if (!dayType) return result("pending", "请设置该日为工作日或节假日。");

    const roundedStart = Math.ceil(first / halfHour) * halfHour;
    const end = Math.floor(last / halfHour) * halfHour;
    if (dayType === "holiday") {
      if (punches.length < 2) return result("review", "节假日只有一条打卡，无法确定起止时间。");
      return result("calculated", "按取整后的首次至末次打卡计算。", roundedStart, end);
    }

    const hasMorningPunch = first < startOfLunch;
    if (last > latePunchThreshold) {
      const start = hasMorningPunch ? startOfWork : endOfLunch;
      const lunch = overlap(start, end, startOfLunch, endOfLunch);
      return result("calculated", "原始末次打卡晚于 20:10，13:00–20:00 全计，20:00 后计至取整后的末次时间。", start, end, lunch);
    }
    if (punches.length < 2) return result("review", "只有一条打卡，无法确定起止时间。");
    if (hasMorningPunch && last < startOfWork) return result("review", "末次打卡早于 08:30，无法确认工作结束时间。");
    const start = hasMorningPunch ? startOfWork : roundedStart;
    const lunch = overlap(start, end, startOfLunch, endOfLunch);
    const eveningBreak = overlap(start, end, startOfBreak, endOfBreak);
    return result("calculated", "按计时起止计算，扣除与午休及傍晚休息重叠的时段。", start, end, lunch + eveningBreak);
  }

  function formatTime(seconds) {
    const parts = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
    return parts.map(part => String(part).padStart(2, "0")).join(":");
  }

  globalThis.ResearchAttendance = { department, dayTypeLabels, readWorkbook, calculateDay, formatTime };
})();
