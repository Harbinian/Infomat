const detailFields = ['job_title', 'gender', 'hire_date', 'personnel_category', 'oa_no'];
const detailSelect = ",employment_stage,job_title,gender,DATE_FORMAT(hire_date,'%Y-%m-%d') AS hire_date,personnel_category,oa_no";
const employmentLabels = {
  在职:'active', 在职已转正:'active_regular', 在职试用期:'active_probation', 在职实习期:'active_internship',
  离职:'leave', 停职:'suspended', 停用:'inactive'
};
const legacyStatuses = ['active','leave','suspended','inactive'];
const stages = {active_regular:'regular', active_probation:'probation', active_internship:'internship'};

function storedEmployment(status) {
  return Object.hasOwn(stages,status) ? {employment_status:'active', employment_stage:stages[status]}
    : {employment_status:status, employment_stage:null};
}

function directoryEmployment(row) {
  if (row?.employment_status === 'active' && row.employment_stage) return `active_${row.employment_stage}`;
  return row?.employment_status;
}

function normalizeEmployment(status, { personnelDetails, invalid }) {
  const code = Object.hasOwn(employmentLabels,status) ? employmentLabels[status] : status;
  if (legacyStatuses.includes(code) || (personnelDetails && Object.hasOwn(stages,code))) return code;
  throw invalid('在职状态无效');
}

function normalizePersonnelDetails(record, invalid) {
  if (record.gender) {
    record.gender = ({男:'male', 女:'female'})[record.gender] || record.gender;
    if (!['male','female'].includes(record.gender)) throw invalid('性别须为男或女');
  }
  if (record.personnel_category) {
    record.personnel_category = ({职员:'staff', 工人:'worker'})[record.personnel_category] || record.personnel_category;
    if (!['staff','worker'].includes(record.personnel_category)) throw invalid('人员类别须为职员或工人');
  }
  if (record.hire_date) {
    const date = /^(\d{4})([-/])(\d{1,2})\2(\d{1,2})$/.exec(record.hire_date);
    if (!date || Number(date[1]) < 1000) throw invalid('入职时间须为有效日期，格式为 YYYY-MM-DD');
    const value = `${date[1]}-${date[3].padStart(2,'0')}-${date[4].padStart(2,'0')}`;
    const time = Date.parse(`${value}T00:00:00Z`);
    if (!Number.isFinite(time) || new Date(time).toISOString().slice(0,10) !== value) throw invalid('入职时间须为有效日期，格式为 YYYY-MM-DD');
    record.hire_date = value;
  }
}

module.exports = {detailFields,detailSelect,storedEmployment,directoryEmployment,normalizeEmployment,normalizePersonnelDetails};
