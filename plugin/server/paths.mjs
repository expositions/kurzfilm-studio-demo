// Path checks shared by the UI server, the plugin hooks and the app's agent
// sandbox. Symlinks are resolved (realpath) before comparing, and comparison
// uses path.relative so Windows drive letters and case are handled correctly.
import fs from 'node:fs';
import path from 'node:path';

/** true if `p` is `root` itself or lies below it (both already absolute). */
export function isInside(root, p) {
  const rel = path.relative(root, p);
  return rel === '' || (!!rel && !rel.startsWith('..') && !path.isAbsolute(rel));
}

/** realpath of `p`, or of its nearest existing ancestor plus the missing rest. */
export function realish(p) {
  let cur = path.resolve(p);
  const rest = [];
  for (;;) {
    try { return path.join(fs.realpathSync.native(cur), ...rest); }
    catch {
      const parent = path.dirname(cur);
      if (parent === cur) return path.resolve(p);
      rest.unshift(path.basename(cur));
      cur = parent;
    }
  }
}

/** Like isInside, but resolves symlinks on both sides first. */
export function isInsideReal(root, p) {
  return isInside(realish(root), realish(p));
}

/** Pipeline ids and step keys end up in file paths – only plain names are allowed. */
export const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;

const GLOB_CHARS = /[*?[\]{}]/;
const PATH_KEYS = ['file_path', 'notebook_path', 'path'];

/**
 * Every path a file tool would touch (file_path/notebook_path/path and, for
 * Glob, the literal prefix of the pattern), resolved against `cwd`.
 */
export function toolPaths(input, cwd, tool = '') {
  if (!input || typeof input !== 'object') return [];
  const out = [];
  for (const k of PATH_KEYS) if (typeof input[k] === 'string' && input[k]) out.push(path.resolve(cwd, input[k]));
  if (tool === 'Glob' && typeof input.pattern === 'string' && input.pattern) {
    const parts = input.pattern.split(/[\\/]/);
    const i = parts.findIndex((s) => GLOB_CHARS.test(s));
    const prefix = (i < 0 ? parts : parts.slice(0, i)).join('/');
    // a pattern is relative to `path` (if given) or cwd
    if (prefix && (path.isAbsolute(prefix) || prefix.includes('..'))) out.push(path.resolve(typeof input.path === 'string' && input.path ? path.resolve(cwd, input.path) : cwd, prefix));
  }
  return out;
}

/** First path of a file-tool call that lies outside `root`, or null. */
export function outsidePath(root, tool, input, cwd = root) {
  for (const p of toolPaths(input, cwd, tool)) if (!isInsideReal(root, p)) return p;
  return null;
}
