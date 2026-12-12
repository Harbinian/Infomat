import {createCertificateReader} from '../esweb-certificate.mjs';
import {checkCertificates} from '../certificate.mjs';

// Read one existing certificate only; the token and original images stay in memory.
const [part,rcId,component,quality,...extra]=process.argv.slice(2);
if (!/^SC[0-9]+$/.test(part ?? '') || !rcId || !component || !quality || extra.length) {
  console.error('用法：node scripts/check-certificate.mjs <完整SC> <表单实例号> <零部件号> <当前质量编号>');
  process.exitCode=2;
} else {
  try {
    const reader=createCertificateReader(process.env);
    if (!reader) throw new Error('未配置勤哲 ESWeb 专用只读接口。');
    const certificate={id:rcId,rcId,part,component,quality,templateId:'10.1'};
    const [result]=await checkCertificates([certificate],reader,quality);
    console.log(JSON.stringify({part,rcId,component,expected:quality,observed:result.quality,
      verified:result.verified,message:result.message,sourceImageSha256:result.imageSha256},null,2));
    if (!result.verified) process.exitCode=1;
  } catch(e) {console.error(e.message);process.exitCode=1;}
}
