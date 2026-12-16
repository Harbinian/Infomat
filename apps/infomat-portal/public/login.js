const form = document.querySelector('#login');
const account = document.querySelector('#account');
const password = document.querySelector('#password');
const reveal = document.querySelector('#reveal');
const submit = document.querySelector('#submit');
const feedback = document.querySelector('#feedback');
const errors = {
  INVALID_LOGIN_FORMAT: '输入格式有误，请检查账号和密码的长度。',
  REQUEST_TOO_LARGE: '输入内容过长，请检查账号和密码的长度。',
  INVALID_CREDENTIALS: '账号或密码有误，请重新输入。',
  PASSWORD_CHANGE_REQUIRED: '请先在主数据平台完成密码修改，再返回登录。',
  LOGIN_RATE_LIMITED: '登录尝试过多，请稍后再试。',
};
function invalid(field, message) {
  feedback.textContent = message;
  field.setAttribute('aria-invalid', 'true');
  field.focus();
}
function showPassword(show) {
  password.type = show ? 'text' : 'password';
  reveal.title = show ? '隐藏密码' : '显示密码';
  reveal.setAttribute('aria-label', reveal.title);
}
reveal.addEventListener('click', () => showPassword(password.type === 'password'));
form.addEventListener('input', () => {
  feedback.textContent = '';
  account.removeAttribute('aria-invalid');
  password.removeAttribute('aria-invalid');
});
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (submit.disabled) return;
  showPassword(false);
  // Native maxlength truncates pasted credentials before we can explain the error.
  const loginName = account.value.trim();
  if (!loginName) return invalid(account, '请输入工号或登录名。');
  if (loginName.length > Number(account.dataset.maxlength))
    return invalid(account, '工号或登录名不能超过 ' + account.dataset.maxlength + ' 个字符。');
  if (!password.value) return invalid(password, '请输入密码。');
  if (password.value.length > Number(password.dataset.maxlength))
    return invalid(password, '密码不能超过 ' + password.dataset.maxlength + ' 个字符。');
  let focus = password;
  submit.disabled = reveal.disabled = account.readOnly = password.readOnly = true;
  submit.textContent = '正在登录…';
  feedback.textContent = '';
  try {
    const prefix = location.pathname.startsWith('/workspace/') ? '/workspace' : '';
    const response = await fetch(prefix + '/api/session/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ loginName, password: password.value }),
      signal: AbortSignal.timeout(30000),
    });
    if (response.ok) {
      password.value = '';
      location.reload();
      return;
    }
    const { error } = await response.json();
    feedback.textContent = errors[error] || '登录服务暂不可用，请稍后重试。';
    if (error === 'INVALID_CREDENTIALS') {
      password.value = '';
      account.setAttribute('aria-invalid', 'true');
      password.setAttribute('aria-invalid', 'true');
    } else if (error === 'INVALID_LOGIN_FORMAT') focus = account;
  } catch {
    feedback.textContent = '未能连接登录服务，请检查网络后重试。';
  }
  submit.textContent = '登录';
  submit.disabled = reveal.disabled = account.readOnly = password.readOnly = false;
  focus.focus();
});
window.addEventListener('pageshow', (event) => {
  if (event.persisted) location.reload();
});
