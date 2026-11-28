#!/usr/bin/env node
// Hook relay: forwards Claude Code hook events to the local Kurzfilm-Studio
// server (live view + control). Silent no-op when the studio is not running.
// Authenticates with the per-start token from the owner-only port file and
// only talks to a port whose studio process is still alive.
import { portFile, readPortFile } from '../server/portfile.mjs';

// Never block Claude Code: hard exit shortly before the hook timeout (5 s).
setTimeout(() => process.exit(0), 4500).unref();

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { input += d; if (input.length > 5e6) process.exit(0); });
process.stdin.on('error', () => process.exit(0));
process.stdin.on('end', async () => {
  try {
    const ev = JSON.parse(input || '{}');
    if (!ev || typeof ev !== 'object') return process.exit(0);
    const envDir = process.env.CLAUDE_PROJECT_DIR;
    const project = envDir && !envDir.includes('${') ? envDir : (typeof ev.cwd === 'string' && ev.cwd) || process.cwd();
    const info = readPortFile(portFile(project));
    if (!info) return process.exit(0);
    const res = await fetch(`http://127.0.0.1:${info.port}/hook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(info.token ? { 'X-Kurzfilm-Token': info.token } : {}) },
      body: JSON.stringify(ev),
      signal: AbortSignal.timeout(3000),
    });
    if (res.ok) {
      const j = await res.json();
      if (j && j.output && typeof j.output === 'object') process.stdout.write(JSON.stringify(j.output));
    }
  } catch {
    // studio not running or unreachable – never block Claude Code
  }
  process.exit(0);
});
