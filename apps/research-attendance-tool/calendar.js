(() => {
  "use strict";

  const annualSchedules = {
    2025: {
      holidays: [
        ["01-01", "01-01"], ["01-28", "02-04"], ["04-04", "04-06"],
        ["05-01", "05-05"], ["05-31", "06-02"], ["10-01", "10-08"],
      ],
      makeupWorkdays: ["01-26", "02-08", "04-27", "09-28", "10-11"],
    },
    2026: {
      holidays: [
        ["01-01", "01-03"], ["02-15", "02-23"], ["04-04", "04-06"], ["05-01", "05-05"],
        ["06-19", "06-21"], ["09-25", "09-27"], ["10-01", "10-07"],
      ],
      makeupWorkdays: ["01-04", "02-14", "02-28", "05-09", "09-20", "10-10"],
    },
    2027: {
      holidays: [
        ["01-01", "01-03"], ["02-05", "02-13"], ["04-03", "04-05"], ["05-01", "05-05"],
        ["06-09", "06-09"], ["09-15", "09-15"], ["10-01", "10-07"],
      ],
      makeupWorkdays: ["01-31", "02-14", "05-08", "09-26", "10-09"],
    },
  };

  function weekdayNumber(date) {
    return new Date(`${date}T00:00:00Z`).getUTCDay();
  }

  function defaultDayType(date) {
    const schedule = annualSchedules[date.slice(0, 4)];
    const day = date.slice(5);
    if (schedule?.makeupWorkdays.includes(day)) return "workday";
    if (schedule?.holidays.some(([from, to]) => day >= from && day <= to)) return "holiday";
    const weekday = weekdayNumber(date);
    return weekday === 0 || weekday === 6 ? "holiday" : "workday";
  }

  globalThis.ResearchAttendanceCalendar = {
    defaultDayType, weekdayNumber, officialYears: Object.keys(annualSchedules),
  };
})();
