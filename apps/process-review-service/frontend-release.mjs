import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';

export const frontendVersionPattern = /^[a-z0-9][a-z0-9-]{0,63}$/;

export function frontendAssets(root) {
  const releasePath = async version => {
    if (!root || !frontendVersionPattern.test(version ?? '')) return null;
    const releases = await realpath(path.join(root, 'releases'));
    const directory = path.join(releases, version);
    if (await realpath(directory) !== directory) return null;
    if (!(await stat(path.join(directory, 'index.html'))).isFile()) return null;
    return directory;
  };
  const active = async () => {
    if (!root) return null;
    try {
      const version = (await readFile(path.join(root, 'active'), 'utf8')).trim();
      const directory = await releasePath(version);
      return directory ? { version, directory } : null;
    } catch {
      return null;
    }
  };
  return { active, releasePath };
}
