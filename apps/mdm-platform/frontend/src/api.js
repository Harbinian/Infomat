import {userMessage} from './businessPresentation.js';
import {protocol} from './protocol.js';
const messages = {
  401: '登录状态已失效，请重新登录。当前输入仍保留。',
  403: '当前身份无权执行此操作，请核对权限或联系负责人。',
  404: '未找到请求的内容，请返回入口重新选择。',
  409: '内容已变化或请求冲突，请重新核对后再操作。当前输入仍保留。',
  413: '提交内容过大，请缩小范围后重试。',
  429: '请求过于频繁，请稍后重试。',
  503: '服务暂不可用，请稍后重试。当前输入仍保留。'
};

export class ApiError extends Error {
  constructor(status, code, fieldErrors) {
    super(messages[status] || (status === 400 ? '请检查填写内容后重试。' : '请求未完成，请稍后重试。当前输入仍保留。'));
    this.status = status;
    this.code = code;
    this.fieldErrors = fieldErrors || {};
    if (code === 'PASSWORD_CHANGE_REQUIRED') this.message = '当前账号需要修改密码，请在当前平台完成修改后重新登录。';
  }
}

export function createApiClient({ fetchImpl = globalThis.fetch, onUnauthorized = () => {}, timeoutMs = 15000 } = {}) {
  const client = protocol.createRequestClient({ fetchImpl, onUnauthorized, timeoutMs });
  async function request(url, { method = 'GET', body, signal, responseType = 'json', headers = {} } = {}) {
    try {
      return await client.request(url, {
        method, body, signal, responseType, bodyEncoding: 'json',
        headers: { Accept: responseType === 'blob' ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'application/json', ...headers }
      });
    } catch (error) {
      if (!(error instanceof protocol.RequestError)) throw error;
      const presented = new ApiError(error.status, error.code, error.fieldErrors);
      if (error.code === 'EMPLOYEE_BASELINE_PENDING') presented.message = '当前员工名录尚未完成首次同步，请稍后再试。';
      if (url.startsWith('/api/master/') && typeof error.body?.error === 'string' && error.status >= 400 && error.status < 500) {
        presented.serverMessage = userMessage(error.body.error, presented.message);
      }
      if (Array.isArray(error.body?.findings)) presented.findings = error.body.findings.map(item => ({ code: item.code, message: userMessage(item.message, '此项术语核对尚未完成，请查看本份材料的术语核对。') }));
      if (error.code === 'TERM_GOVERNANCE_USAGE_REVIEW_REQUIRED') {
        presented.message = '请先完成本份材料的术语核对及所需的负责人确认，再提交。填写的内容仍保留。';
        presented.serverMessage = presented.message;
      }
      if ((url.startsWith('/api/terminology-governance/') || url.startsWith('/api/process-v7-preview/') || url.startsWith('/api/process-authoring/')) && typeof error.body?.error === 'string') presented.serverMessage = userMessage(error.body.error,presented.message);
      if (url.startsWith('/api/directory/') && error.status >= 400 && error.status < 500 && typeof error.body?.error === 'string') {
        presented.directoryMessage = userMessage(error.body.error,presented.message);
      }
      // A lost write receipt does not prove that the operation failed.
      if(method.toUpperCase()!=='GET'&&(error.status===0||error.status>=500||['NETWORK_ERROR','REQUEST_TIMEOUT','INVALID_RESPONSE'].includes(error.code))){presented.resultUnknown=true;presented.message='本次提交结果尚未确认，请先查看最新记录再继续办理。填写的内容仍保留。';presented.serverMessage=presented.message;presented.directoryMessage=presented.message;}
      presented.importStatus = error.importStatus;
      throw presented;
    }
  }
  return { request, resetSession: client.resetSession };
}
