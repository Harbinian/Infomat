// Install a local dispatcher only in this checkout's private hooks directory.
import { execFileSync } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { existsSync, realpathSync, readFileSync, writeFileSync, lstatSync } from 'node:fs';
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const directory = realpathSync(git('rev-parse', '--absolute-git-dir'));
const file = resolve(git('rev-parse', '--git-path', 'hooks/pre-commit'));
if (realpathSync(dirname(file)) !== resolve(directory, 'hooks') || !existsSync('.githooks/pre-commit'))
  throw Error('Custom Git hooks directory. Existing hooks left unchanged.');
const data = '#!/bin/sh\n# Infomat quality hook v1\nexec sh .githooks/pre-commit\n';
const existing = lstatSync(file, { throwIfNoEntry: false });
if (existing) {
  if (!existing.isFile() || existing.size !== Buffer.byteLength(data) || readFileSync(file, 'utf8') !== data)
    throw Error('Existing pre-commit hook left unchanged');
} else writeFileSync(file, data, { flag: 'wx', mode: 0o755 });
console.log('Local pre-commit hook installed');
