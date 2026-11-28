// Where the MCP server publishes its UI port so the hook relay can find it.
// A fixed per-user location: Claude Code gives MCP servers and hooks different
// plugin data paths, so CLAUDE_PLUGIN_DATA cannot be used as a shared meeting point.
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';

export function portFile(projectDir) {
  const key = createHash('sha1').update(path.resolve(projectDir)).digest('hex').slice(0, 12);
  return path.join(os.homedir(), '.kurzfilm-studio', 'ports', `${key}.json`);
}
