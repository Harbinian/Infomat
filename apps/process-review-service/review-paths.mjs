import { isDeepStrictEqual } from 'node:util';

export const overlaps = (a, b) =>
  a === '' || b === '' || a === b || a.startsWith(b + '/') || b.startsWith(a + '/');

function childPath(pointer, key) {
  return pointer + '/' + key.replace(/~/g, '~0').replace(/\//g, '~1');
}

export function changedPaths(before, after, pointer = '') {
  if (isDeepStrictEqual(before, after)) return [];
  if (
    !before ||
    !after ||
    typeof before !== 'object' ||
    typeof after !== 'object' ||
    Array.isArray(before) !== Array.isArray(after)
  )
    return [pointer];
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...keys].flatMap((key) => {
    const at = childPath(pointer, key);
    return !Object.hasOwn(before, key) || !Object.hasOwn(after, key)
      ? [at]
      : changedPaths(before[key], after[key], at);
  });
}

// Deletion confirmation checks missing keys even if an array replaces an object.
// Do not reduce this to the shorter list of changed parent paths.
export function removedPaths(before, after, pointer = '') {
  if (!before || typeof before !== 'object') return [];
  if (!after || typeof after !== 'object') return [pointer];
  return Object.keys(before).flatMap((key) => {
    const at = childPath(pointer, key);
    return Object.hasOwn(after, key) ? removedPaths(before[key], after[key], at) : [at];
  });
}
