// Install a local dispatcher only in this checkout's private hooks directory.
import { execFileSync } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import {
  accessSync,
  constants,
  existsSync,
  realpathSync,
  readFileSync,
  writeFileSync,
  lstatSync,
  mkdirSync,
} from 'node:fs';
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const directory = realpathSync(git('rev-parse', '--absolute-git-dir'));
const file = resolve(git('rev-parse', '--git-path', 'hooks/pre-commit'));
const hooks = resolve(directory, 'hooks');
if (
  realpathSync(git('rev-parse', '--git-common-dir')) !== directory ||
  dirname(file) !== hooks ||
  !existsSync('.githooks/pre-commit')
)
  throw Error('Custom Git hooks directory or missing project hook. Existing hooks left unchanged.');
// A checkout initialized with an empty Git template has no hooks directory.
if (!lstatSync(hooks, { throwIfNoEntry: false })) mkdirSync(hooks);
if (!lstatSync(hooks).isDirectory() || realpathSync(hooks) !== hooks)
  throw Error('Custom Git hooks directory. Existing hooks left unchanged.');
const data = '#!/bin/sh\n# Infomat quality hook v1\nexec sh .githooks/pre-commit\n';
const existing = lstatSync(file, { throwIfNoEntry: false });
if (existing) {
  if (!existing.isFile() || existing.size !== Buffer.byteLength(data) || readFileSync(file, 'utf8') !== data)
    throw Error('Existing pre-commit hook left unchanged');
} else writeFileSync(file, data, { flag: 'wx', mode: 0o755 });
if (process.platform !== 'win32') accessSync(file, constants.X_OK);
console.log('Local pre-commit hook installed');
