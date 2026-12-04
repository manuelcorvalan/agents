// Tests for .opencode/plugins/factory-sync.js (BOOT-013). Run: node --test bin/
// Each case copies the plugin into a temp project and imports it in a child
// node, so the module-load sync runs fresh against a fake .factory/bin/factory-init.mjs.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PLUGIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.opencode', 'plugins', 'factory-sync.js');

const dirs = [];
after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

function load(factoryInit, env = {}) {
  // Node realpaths import.meta.url (macOS /var -> /private/var), so the plugin sees the real path.
  const proj = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'factory-sync-')));
  dirs.push(proj);
  const dst = path.join(proj, '.opencode', 'plugins', 'factory-sync.js');
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(PLUGIN, dst);
  if (factoryInit) {
    fs.mkdirSync(path.join(proj, '.factory', 'bin'), { recursive: true });
    fs.writeFileSync(path.join(proj, '.factory', 'bin', 'factory-init.mjs'), factoryInit);
  }
  const code = `const m = await import(${JSON.stringify(pathToFileURL(dst).href)}); console.log(JSON.stringify({ id: m.default.id, keys: Object.keys(m) }));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', env: { ...process.env, ...env }, timeout: 30000 });
  return { proj, r, out: JSON.parse(r.stdout.trim().split('\n').pop()) };
}

// Fake factory-init: records its argv and FACTORY_NO_AUTOSYNC, prints noise on stdout.
const RECORDER = `import fs from 'node:fs'; import path from 'node:path';
fs.writeFileSync(path.join(process.argv[process.argv.length - 1], 'ran.json'), JSON.stringify({ args: process.argv.slice(2), off: process.env.FACTORY_NO_AUTOSYNC ?? null }));
console.log('stdout noise');`;

test('runs factory-init --sync --hook <project> with env passed through, no stdout', () => {
  const { proj, r, out } = load(RECORDER, { FACTORY_NO_AUTOSYNC: '1' });
  const ran = JSON.parse(fs.readFileSync(path.join(proj, 'ran.json'), 'utf8'));
  assert.deepEqual(ran.args, ['--sync', '--hook', proj]);
  assert.equal(ran.off, '1');
  assert.equal(r.stderr, '');
  assert.doesNotMatch(r.stdout, /stdout noise/);
  assert.match(out.id, /^factory-sync-[0-9a-f]+$/);
  assert.deepEqual(out.keys, ['default']); // OpenCode 1 calls every exported function
});

test('no .factory: silent no-op', () => {
  const { r } = load(null);
  assert.equal(r.status, 0);
  assert.equal(r.stderr, '');
});

test('failing factory-init: load still succeeds, one stderr line', () => {
  const { r } = load(`console.error('boom1\\nboom2'); process.exit(3);`);
  assert.equal(r.status, 0);
  assert.equal(r.stderr, 'boom1\n');
});

test('different locations get different ids', () => {
  assert.notEqual(load(null).out.id, load(null).out.id);
});
