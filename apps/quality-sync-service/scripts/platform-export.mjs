import { posix } from 'node:path';
import { RequestError } from '../workflow.mjs';
import { runCurrentCertificateExport } from './check-current-certificate-export.mjs';

const root = '/exports';

export function exportDirectoryForPlatform(value) {
  if (typeof value !== 'string' || value.length > 512 || /[\u0000-\u001f\u007f<>:"|?*]/u.test(value))
    throw new RequestError(400,'请输入中台导出目录下的子目录名。');
  const segments = value.replaceAll('\\','/').split('/');
  if (segments.some(segment => !segment || segment.trim() !== segment || segment === '.' ||
      segment.endsWith('.') || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(segment)))
    throw new RequestError(400,'请输入有效的导出子目录名。');
  return posix.join(root,...segments);
}

export function createPlatformExportReader(env, readExport = runCurrentCertificateExport) {
  return async ([part,instance,directory],options = {}) => {
    // Verify the saved path again on completion. The existing reader also checks
    // every directory and file for symlinks and validates each image against SQL.
    if (typeof directory !== 'string' || !directory.startsWith(root + '/') ||
        exportDirectoryForPlatform(directory.slice(root.length+1)) !== directory)
      throw new RequestError(400,'合格证导出必须位于中台导出子目录内。');
    return readExport([part,instance,directory],{...options,env});
  };
}
