import { useCallback, useEffect, useRef, useState } from 'react';
import { businessText, userMessage } from './businessPresentation.js';
import { useUnsavedInput } from './components.jsx';

export const categoryNames = {employees: '员工名录', inventory: '存货档案'};
export const display = value => value === null || value === undefined || value === '' ? '—' : businessText(value);
export function dateTime(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? display(value) : date.toLocaleString('zh-CN', {hour12: false});
}

export function useResource(api, url, {retainWhileLoading = false} = {}) {
  const [version, setVersion] = useState(0);
  const [result, setResult] = useState({});
  const reload = useCallback(() => setVersion(v => v + 1), []);
  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    api.request(url, {signal: controller.signal})
      .then(data => { if (!controller.signal.aborted) setResult({url, version, data}); })
      .catch(error => { if (!controller.signal.aborted) setResult({url, version, error}); });
    return () => controller.abort();
  }, [api, url, version]);
  const current = result.url === url && result.version === version;
  return {data: current || (retainWhileLoading && result.url === url) ? result.data : null, error: current ? result.error : null, reload};
}

export function Loading({resource}) {
  return resource.error
    ? <div className="notice danger" role="alert">{userMessage(resource.error)} <button onClick={resource.reload}>重新读取</button></div>
    : <p role="status" className="muted">正在读取…</p>;
}

export function useAction() {
  const [feedback, setFeedback] = useState(null);
  const [busy, setBusy] = useState(false);
  const active = useRef(null);
  useEffect(() => () => active.current?.abort(), []);
  async function run(operation) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setFeedback(null);
    try {
      const message = await operation(controller.signal);
      if (!controller.signal.aborted && message) setFeedback({message});
    } catch (error) {
      if (!controller.signal.aborted) setFeedback({error: true, message: userMessage(error)});
    } finally {
      if (!controller.signal.aborted) setBusy(false);
      active.current = null;
    }
  }
  return {busy, feedback, run, clear: () => setFeedback(null)};
}

export function Feedback({action}) {
  return action.feedback && <div className={'notice ' + (action.feedback.error ? 'danger' : 'success')} role={action.feedback.error ? 'alert' : 'status'}>{action.feedback.message}</div>;
}

export function useDraft(initial = {}) {
  const [values, setValues] = useState(initial);
  const [dirty, setDirty] = useUnsavedInput();
  function change(key, value) {
    setValues(old => ({...old, [key]: value}));
    setDirty(true);
  }
  function reset(value = {}) { setValues(value); setDirty(false); }
  function canDiscard() { return !dirty || window.confirm('当前有未保存的输入。放弃这些输入并继续？'); }
  return {values, change, reset, canDiscard, dirty};
}

export function Field({label, value = '', onChange, options, area, required, ...props}) {
  const input = {value: value ?? '', onChange: e => onChange(e.target.value), required, ...props};
  return <label className="field"><span>{label}{required && <small aria-label="必填"> *</small>}</span>
    {options ? <select {...input}><option value="">请选择</option>{options.map(([key, text]) => <option key={key} value={key}>{text}</option>)}</select>
      : area ? <textarea {...input} rows={2}/> : <input {...input}/>}
  </label>;
}

export function Table({columns, rows, rowKey = r => r.id, empty = '暂无记录。', label}) {
  return <div className="table-wrap"><table aria-label={label}><thead><tr>{columns.map(([name]) => <th key={name} scope="col">{name}</th>)}</tr></thead>
    <tbody>{rows.map((row, index) => <tr key={rowKey(row, index)}>{columns.map(([name, cell]) => <td key={name}>{typeof cell === 'function' ? cell(row) : display(row[cell])}</td>)}</tr>)}</tbody>
  </table>{!rows.length && <p className="empty">{empty}</p>}</div>;
}
