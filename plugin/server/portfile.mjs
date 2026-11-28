// Where the MCP server publishes its UI port (and the hook token) so the hook
// relay can find it. A fixed per-user location: Claude Code gives MCP servers
// and hooks different plugin data paths, so CLAUDE_PLUGIN_DATA cannot be used
// as a shared meeting point. The file is readable by the owner only (0600).
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { createHash } from 'node:crypto';

export function portFile(projectDir) {
  const key = createHash('sha1').update(path.resolve(projectDir)).digest('hex').slice(0, 12);
  return path.join(os.homedir(), '.kurzfilm-studio', 'ports', `${key}.json`);
}

/** Write the port file atomically with owner-only permissions. */
export function writePortFile(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
  try { fs.chmodSync(tmp, 0o600); } catch {}
  fs.renameSync(tmp, file);
}

/** Read the port file; null if missing, unreadable or its process is gone. */
export function readPortFile(file) {
  let d;
  try { d = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
  if (!d || !Number.isInteger(d.port) || d.port <= 0 || d.port > 65535) return null;
  if (Number.isInteger(d.pid)) {
    try { process.kill(d.pid, 0); } catch (e) { if (e.code === 'ESRCH') return null; }
  }
  return d;
}
