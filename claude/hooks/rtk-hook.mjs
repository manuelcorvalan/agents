#!/usr/bin/env node
// PreToolUse(Bash) hook (ADR-0005, BOOT-017): pipes the hook JSON to `rtk hook claude` and relays its stdout
// only when rtk exits 0. Exec form, no shell (the POSIX `command -v` guard breaks under PowerShell).
// Never blocks a tool call: always exit 0. rtk missing, failing, or already hooked in settings -> no output.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

// A global/project `rtk hook` entry already rewrites the command; running ours too would double-rewrite.
// Same match as globalRtkHook in bin/factory-init.mjs.
function rtkHookConfigured(project, home = os.homedir()) {
  const files = [path.join(home, '.claude', 'settings.json'),
    path.join(project, '.claude', 'settings.json'), path.join(project, '.claude', 'settings.local.json')];
  return files.some((f) => {
    try {
      const s = JSON.parse(fs.readFileSync(f, 'utf8'));
      return Object.values(s?.hooks ?? {}).flat().flatMap((m) => m?.hooks ?? [])
        .some((h) => /\brtk(\.exe)?["']?\s+hook\b|rtk-rewrite/.test(`${h?.command ?? ''} ${[h?.args ?? []].flat().join(' ')}`));
    } catch { return false; }
  });
}

// win32: only .EXE/.COM, spawn without a shell rejects .cmd/.bat (returns 'shim' so we can hint once).
function findRtk(env = process.env) {
  const win = process.platform === 'win32';
  const exts = win ? ['.EXE', '.COM', '.CMD', '.BAT'] : [''];
  const dirs = (env.PATH || env.Path || '').split(win ? ';' : ':').filter(Boolean);
  let shim = false;
  for (const d of dirs) for (const x of exts) {
    const p = path.join(d, `rtk${x}`);
    try {
      if (!fs.statSync(p).isFile()) continue;
      if (/\.(cmd|bat)$/i.test(x)) { shim = true; continue; }
      if (!win) fs.accessSync(p, fs.constants.X_OK);
      return p;
    } catch {}
  }
  return shim ? 'shim' : null;
}

try {
  const input = fs.readFileSync(0);
  let cwd = '';
  try { cwd = JSON.parse(input.toString('utf8')).cwd || ''; } catch {}
  if (!rtkHookConfigured(process.env.CLAUDE_PROJECT_DIR || cwd || process.cwd())) {
    const rtk = findRtk();
    if (rtk === 'shim') process.stderr.write('rtk-hook: only rtk.cmd/.bat found on PATH; install rtk.exe to enable rewrites\n');
    else if (rtk) {
      const r = spawnSync(rtk, ['hook', 'claude'], { input, timeout: 10000, windowsHide: true });
      if (!r.error && r.status === 0) { if (r.stdout?.length) process.stdout.write(r.stdout); }
      else process.stderr.write(`rtk-hook: rtk ${r.error ? r.error.code || r.error.message : `exited ${r.status ?? r.signal}`}\n`);
    }
  }
} catch {}
process.exitCode = 0;
