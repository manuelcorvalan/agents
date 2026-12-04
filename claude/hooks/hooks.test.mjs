// Self-checks for the plugin hooks (BOOT-010, BOOT-017). Run: node --test claude/hooks/
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const dirs = [];
after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'hooks-test-')); dirs.push(d); return d; };
const run = (script, env, input = '') =>
  spawnSync(process.execPath, [path.join(here, script)], { env: { ...process.env, ...env }, input, encoding: 'utf8' });
const J = JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git status' } });
const ctxOf = (r) => JSON.parse(r.stdout).hookSpecificOutput.additionalContext;

// Fake rtk that echoes its args and stdin, then exits with `code`. Fresh HOME/project so real settings don't leak in.
function fakeRtk(code) {
  const d = tmp();
  fs.writeFileSync(path.join(d, 'rtk'), `#!/bin/sh\necho "args=$*"\ncat\necho err >&2\nexit ${code}\n`, { mode: 0o755 });
  return { PATH: `${d}:/usr/bin:/bin`, HOME: tmp(), CLAUDE_PROJECT_DIR: tmp() };
}
const settings = (dir, obj) => {
  fs.mkdirSync(path.join(dir, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.claude', 'settings.json'), JSON.stringify(obj));
};
const RTK_HOOK = { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'rtk hook claude' }] }] } };

test('rtk-hook: rtk missing -> exit 0, no output', () => {
  const r = run('rtk-hook.mjs', { PATH: tmp(), Path: undefined, HOME: tmp(), CLAUDE_PROJECT_DIR: tmp() }, J);
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '');
});

test('rtk-hook: rtk exit 0 -> relays stdin and stdout, exit 0', { skip: process.platform === 'win32' }, () => {
  const r = run('rtk-hook.mjs', fakeRtk(0), J);
  assert.equal(r.status, 0);
  assert.equal(r.stdout, `args=hook claude\n${J}`);
  assert.equal(r.stderr, '');
});

test('rtk-hook: rtk non-zero (even 2) -> exit 0, no stdout, one stderr line', { skip: process.platform === 'win32' }, () => {
  for (const code of [2, 3]) {
    const r = run('rtk-hook.mjs', fakeRtk(code), J);
    assert.equal(r.status, 0);
    assert.equal(r.stdout, '');
    assert.equal(r.stderr, `rtk-hook: rtk exited ${code}\n`);
  }
});

test('rtk-hook: rtk hook already in ~/.claude or project settings -> skip, no output', { skip: process.platform === 'win32' }, () => {
  const g = fakeRtk(0);
  settings(g.HOME, RTK_HOOK);
  assert.deepEqual([run('rtk-hook.mjs', g, J).stdout, run('rtk-hook.mjs', g, J).status], ['', 0]);
  const p = fakeRtk(0);
  settings(p.CLAUDE_PROJECT_DIR, RTK_HOOK);
  assert.equal(run('rtk-hook.mjs', p, J).stdout, '');
  const bad = fakeRtk(0); // unparsable settings: ignored, rtk still runs
  fs.mkdirSync(path.join(bad.HOME, '.claude'));
  fs.writeFileSync(path.join(bad.HOME, '.claude', 'settings.json'), '{nope');
  assert.match(run('rtk-hook.mjs', bad, J).stdout, /^args=hook claude/);
});

test('session-start: no .factory in project -> no sync; pm-context still emitted, root expanded, capped', () => {
  const root = tmp();
  fs.mkdirSync(path.join(root, 'claude'));
  fs.mkdirSync(path.join(root, 'bin'));
  fs.writeFileSync(path.join(root, 'bin', 'factory-init.mjs'), 'process.exit(9)'); // plugin copy must NOT run
  fs.writeFileSync(path.join(root, 'claude', 'pm-context.md'), 'Read `${CLAUDE_PLUGIN_ROOT}/agents/x.md`\n' + 'x'.repeat(20000));
  const r = run('session-start.mjs', { CLAUDE_PLUGIN_ROOT: root, CLAUDE_PROJECT_DIR: tmp() });
  assert.equal(r.status, 0);
  assert.equal(r.stderr, '');
  const ctx = ctxOf(r);
  assert.ok(ctx.startsWith(`Read \`${root.replace(/\\/g, '/')}/agents/x.md\``));
  assert.ok(!ctx.includes('${CLAUDE_PLUGIN_ROOT}'));
  assert.ok(ctx.length <= 9500);
});

test('session-start: runs <project>/.factory/bin/factory-init.mjs; failure exits 0; root falls back to <project>/.factory', () => {
  const proj = tmp();
  fs.mkdirSync(path.join(proj, '.factory', 'bin'), { recursive: true });
  fs.writeFileSync(path.join(proj, '.factory', 'bin', 'factory-init.mjs'),
    `import fs from 'node:fs'; fs.writeFileSync(process.argv.at(-1) + '/ran', process.argv.slice(2).join(' ')); console.error('boom'); process.exit(3);`);
  // CLAUDE_PLUGIN_ROOT unset: pm-context comes from this repo (script-relative), placeholder -> <project>/.factory
  const r = run('session-start.mjs', { CLAUDE_PLUGIN_ROOT: '', CLAUDE_PROJECT_DIR: proj });
  assert.equal(r.status, 0);
  assert.equal(fs.readFileSync(path.join(proj, 'ran'), 'utf8'), `--sync --hook ${proj}`);
  const ctx = ctxOf(r);
  assert.match(ctx, /\n\nboom$/);
  assert.ok(ctx.includes(`${path.join(proj, '.factory').replace(/\\/g, '/')}/agents/`));
  assert.ok(!ctx.includes('${CLAUDE_PLUGIN_ROOT}'));
});

test('session-start: no pm-context.md and no .factory -> no stdout', () => {
  const r = run('session-start.mjs', { CLAUDE_PLUGIN_ROOT: tmp(), CLAUDE_PROJECT_DIR: tmp() });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '');
});
