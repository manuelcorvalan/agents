// Tests for bin/gh-project-check. Run: node --test bin/gh-project-check.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const BIN = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(BIN, 'gh-project-check');
// Windows env keys are case-insensitive but a copied object is not: reuse the existing PATH key ('Path').
const PATH_KEY = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';

// Copy the script into a temp bin/ so FACTORY_ROOT points at an empty dir (no real .env),
// and stub `gh` on PATH so nothing reaches the network. self-test only needs `command -v gh`.
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-project-check-'));
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin);
  const script = path.join(bin, 'gh-project-check');
  fs.copyFileSync(SCRIPT, script);
  fs.chmodSync(script, 0o755);
  const stub = path.join(root, 'stub-bin');
  fs.mkdirSync(stub);
  fs.writeFileSync(path.join(stub, 'gh'), [
    '#!/bin/sh',
    'if [ "$1" = "auth" ]; then',
    '  echo "  - Token scopes: \'gist\', \'project\', \'repo\'"',
    'elif [ "$1" = "project" ]; then',
    "  echo '{\"number\":7}'",
    'fi',
    'exit 0',
    '',
  ].join('\n'));
  fs.chmodSync(path.join(stub, 'gh'), 0o755);
  const env = { ...process.env, [PATH_KEY]: `${stub}${path.delimiter}${process.env[PATH_KEY]}` };
  delete env.GITHUB_PROJECT_OWNER;
  delete env.GITHUB_PROJECT_NUMBER;
  return { root, script, env, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

const run = (f, args, env = {}) => spawnSync('bash', [f.script, ...args], { encoding: 'utf8', cwd: f.root, env: { ...f.env, ...env } });

test('--self-test exits 0', () => {
  const f = fixture();
  try {
    const r = run(f, ['--self-test']);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /self-test ok/);
  } finally { f.cleanup(); }
});

test('missing GITHUB_PROJECT_OWNER/NUMBER exits 1', () => {
  const f = fixture();
  try {
    const r = run(f, []);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /GitHub Project not configured \(missing: GITHUB_PROJECT_OWNER,GITHUB_PROJECT_NUMBER\)/);
  } finally { f.cleanup(); }
});

test('owner/number parsed from env; no network (stubbed gh)', () => {
  const f = fixture();
  try {
    const r = run(f, [], { GITHUB_PROJECT_OWNER: 'acme', GITHUB_PROJECT_NUMBER: '7' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /GitHub Project configured and reachable: acme\/7/);
  } finally { f.cleanup(); }
});
