#!/usr/bin/env node
// Hook relay: forwards Claude Code hook events to the local Kurzfilm-Studio
// server (live view + control). Silent no-op when the studio is not running.
import fs from 'node:fs';
import { portFile } from '../server/portfile.mjs';

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => (input += d));
process.stdin.on('end', async () => {
  try {
    const ev = JSON.parse(input || '{}');
    const envDir = process.env.CLAUDE_PROJECT_DIR;
    const project = envDir && !envDir.includes('${') ? envDir : ev.cwd || process.cwd();
    const { port } = JSON.parse(fs.readFileSync(portFile(project), 'utf8'));
    const res = await fetch(`http://127.0.0.1:${port}/hook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(ev),
      signal: AbortSignal.timeout(3000),
    });
    const j = await res.json();
    if (j.output) process.stdout.write(JSON.stringify(j.output));
  } catch {
    // studio not running or unreachable – never block Claude Code
  }
  process.exit(0);
});
