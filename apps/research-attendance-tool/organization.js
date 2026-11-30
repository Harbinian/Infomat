(() => {
  "use strict";

  const unmatched = "unmatched";
  const departmentKey = id => id == null ? null : `department:${id}`;
  const officeKey = id => `office:${id}`;
  const compareChinese = (a, b) => a.localeCompare(b, "zh-CN");
  const personKey = (badge, name) => JSON.stringify([badge, name]);

  function addMatch(index, key, value) {
    const matches = index.get(key) ?? [];
    matches.push(value);
    index.set(key, matches);
  }

  function createOrganizationFilter(snapshot, defaultDepartment) {
    const units = new Map();
    const labels = new Map();
    const identities = new Map();
    for (const row of snapshot.departments) {
      const key = departmentKey(row.id);
      units.set(key, { key, name: row.name, parent: departmentKey(row.parent_id), isOffice: false });
      addMatch(labels, row.name.trim(), key);
    }
    for (const row of snapshot.offices) {
      const key = officeKey(row.id);
      units.set(key, { key, name: row.name, parent: departmentKey(row.department_id), isOffice: true });
      addMatch(labels, row.name.trim(), key);
    }
    for (const person of snapshot.persons) {
      addMatch(identities, personKey(person.employee_no, person.person_name.trim()), person);
    }

    function ancestry(key) {
      const chain = new Set();
      while (units.has(key) && !chain.has(key)) {
        chain.add(key);
        key = units.get(key).parent;
      }
      return [...chain];
    }

    function path(key) {
      return ancestry(key).reverse().map(value => units.get(value).name).join(" / ");
    }

    function classify(person) {
      const matches = labels.get(person.group) ?? [];
      const identityMatches = identities.get(personKey(person.badge, person.name)) ?? [];
      const identity = identityMatches.length === 1 ? identityMatches[0] : null;
      const identityDepartment = departmentKey(identity?.current_department_id);
      const identityOffices = (identity?.office_ids ?? []).map(officeKey)
        .filter(key => units.has(key) && units.get(key).parent === identityDepartment);
      const identityUnits = [identityDepartment, ...identityOffices];
      const agreeingUnits = matches.filter(key => identityUnits.includes(key));
      const primary = matches.length === 1 ? matches[0]
        : agreeingUnits.length === 1 ? agreeingUnits[0]
        : matches.length === 0 && units.has(identityDepartment) ? identityDepartment : null;
      if (!primary) return { keys: [unmatched], label: "未匹配组织" };
      const officeMemberships = primary === identityDepartment ? identityOffices : [];
      const assigned = officeMemberships.length ? officeMemberships : [primary];
      const keys = [...new Set(assigned.flatMap(ancestry))];
      return { keys, label: assigned.map(path).sort(compareChinese).join("；") };
    }

    const options = [...units.keys()].map(key => ({ key, label: path(key) }))
      .sort((a, b) => compareChinese(a.label, b.label));
    const defaultMatches = (labels.get(defaultDepartment) ?? []).filter(key => !units.get(key).isOffice);
    return { options, classify, defaultKey: defaultMatches.length === 1 ? defaultMatches[0] : "", unmatched };
  }

  globalThis.ResearchAttendanceOrganization = { createOrganizationFilter };
})();
