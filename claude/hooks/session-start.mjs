#!/usr/bin/env node
// SessionStart hook (ADR-0005 decision 7, BOOT-010): runs the project's own
// `.factory/bin/factory-init.mjs --sync --hook <project>`, then prints claude/pm-context.md as additionalContext.
// The sync source is the project's .factory, never CLAUDE_PLUGIN_ROOT: that can be the plugin cache copy.
// No .factory/bin/factory-init.mjs (not a factory project, or the factory repo itself) -> no sync, silent.
// Exec form (`node <script>`): no shell on any OS. Never fails the session: always exit 0, problems go to stderr.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const MAX_CONTEXT = 9500; // Claude Code caps additionalContext at 10,000 chars
const root = process.env.CLAUDE_PLUGIN_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const project = path.resolve(process.env.CLAUDE_PROJECT_DIR || process.cwd());
const script = path.join(project, '.factory', 'bin', 'factory-init.mjs');

let note = '';
try {
  if (fs.existsSync(script)) {
    const r = spawnSync(process.execPath, [script, '--sync', '--hook', project],
      { encoding: 'utf8', timeout: 25000, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    const err = (r.stderr || '').trim();
    if (err) process.stderr.write(err + '\n');
    if (r.error) process.stderr.write(`factory-init: ${r.error.message}\n`);
    note = err.split(/\r?\n/).filter(Boolean).pop() || (r.error ? `factory-init: ${r.error.message}` : '');
  }
} catch (e) { process.stderr.write(`factory-init: ${e.message}\n`); }

try {
  let ctx = '';
  const f = path.join(root, 'claude', 'pm-context.md');
  note = note.slice(0, 1000);
  if (fs.existsSync(f)) {
    // Hook output is not expanded by Claude Code: substitute the plugin root ourselves (forward slashes).
    const abs = (process.env.CLAUDE_PLUGIN_ROOT || path.join(project, '.factory')).replace(/\\/g, '/');
    ctx = fs.readFileSync(f, 'utf8').replaceAll('${CLAUDE_PLUGIN_ROOT}', () => abs)
      .slice(0, MAX_CONTEXT - note.length - 2); // keep the note visible
  }
  if (note) ctx += `${ctx ? '\n\n' : ''}${note}`;
  if (ctx) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: ctx } }));
} catch (e) { process.stderr.write(`session-start: ${e.message}\n`); }
process.exitCode = 0;
