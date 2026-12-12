import { createHash } from 'node:crypto';
import { PNG } from 'pngjs';
import jsQR from 'jsqr';

// Template 10.1 uses model 180: first the component number, then four ASCII
// spaces, then the quality number. QR model 89 separately identifies the SC line.
export function decodePng(image) {
  if (!Buffer.isBuffer(image) || image.length < 33 || image.length > 8*1024*1024 ||
      !image.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')) ||
      image.toString('ascii',12,16) !== 'IHDR') throw new Error('未取得可核验的 PNG 码图。');
  const width=image.readUInt32BE(16), height=image.readUInt32BE(20);
  if (!width || !height || width*height>4000000 || width>4096 || height>4096)
    throw new Error('合格证码图大小超出读取范围。');
  const png=PNG.sync.read(image);
  const pixels=new Uint8ClampedArray(png.data.buffer,png.data.byteOffset,png.data.byteLength);
  const code=jsQR(pixels,png.width,png.height,{inversionAttempts:'attemptBoth'});
  if (!code?.data) throw new Error('未能从合格证图片识读二维码。');
  // The supplied certificate sample encodes one C string terminator in byte mode.
  // Remove that single terminator only; every space in both fields is meaningful.
  const data=code.data.endsWith('\0') ? code.data.slice(0,-1) : code.data;
  if (!data || /[\u0000-\u001f\u007f]/u.test(data)) throw new Error('合格证码中存在异常控制字符。');
  return data;
}

export function sameCertificates(planned=[], current=[]) {
  if (planned.length!==current.length) return false;
  const original=new Map(planned.map(c=>[c.id,c]));
  return original.size===planned.length && new Set(current.map(c=>c.id)).size===current.length && current.every(c=>{
    const old=original.get(c.id);
    return old && old.rcId===c.rcId && old.component===c.component && old.part===c.part;
  });
}
export async function checkCertificates(certs,reader,target) {
  const results=[];
  for (const c of certs) {
    const item={id:c.id,rcId:c.rcId,component:c.component,verified:false,read:false};
    try {
      if (!reader) throw new Error('尚未配置勤哲合格证源图读取接口。');
      const received=await reader.read(c);
      if (received.rcId!==c.rcId || received.part!==c.part) throw new Error('读取的合格证与本次表单实例或零件不符。');
      if (received.leftImage && decodePng(received.leftImage)!==c.part)
        throw new Error('普通零件码读出的 SC 编号与本件不符。');
      const actual=decodePng(received.image);
      const prefix=c.component+'    ';
      if (!actual.startsWith(prefix)) throw new Error('产品合格证码的零部件号或分隔格式不符。');
      item.read=true;
      item.quality=actual.slice(prefix.length);
      item.imageSha256=createHash('sha256').update(received.image).digest('hex');
      item.verified=actual===prefix+target;
      item.message=item.verified?'已从源图扫到目标质量编号。':'源图扫出的质量编号尚未达到目标。';
    } catch (e) {
      item.message=e instanceof Error && /^[\u3400-\u9fff]/u.test(e.message) && e.message.length<=180
        ? e.message : '当前无法读取或解码勤哲源图。';
    }
    results.push(item);
  }
  return results;
}
