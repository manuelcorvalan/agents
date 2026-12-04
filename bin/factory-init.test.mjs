// Tests for bin/factory-init.mjs. Run: node --test bin/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  parseArgs, sha256, hashMatches, readManifest, plan, factorySha, parseVersion, cmpVersion, checkTools, checkManifest, checkSkills, q, MANIFEST,
} from './factory-init.mjs';

const BIN = path.dirname(fileURLToPath(import.meta.url));
const LF = 'line one\nline two\n';
const LF_SHA = sha256(Buffer.from(LF));

function write(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

// Temp factory (script + python verifier copied in), fake HOME, synced project.
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-init-'));
  const fac = path.join(root, 'factory'), prj = path.join(root, 'project'), home = path.join(root, 'home');
  const oc = path.join(root, 'oc-skills');
  write(path.join(fac, 'bin', 'factory-init.mjs'), fs.readFileSync(path.join(BIN, 'factory-init.mjs')));
  write(path.join(fac, 'bin', 'skills-verify'), fs.readFileSync(path.join(BIN, 'skills-verify')));
  write(path.join(fac, 'tools.lock.json'), JSON.stringify({ tools: { node: { required: true, min: '22.0.0' }, rtk: { required: false, version: '1.3.0' } } }));
  write(path.join(fac, 'agents', 'pm.md'), 'pm\n');
  write(path.join(fac, 'commands', 'c.md'), 'c\n');
  write(path.join(fac, 'opencode.json'), '{}\n');
  const skill = (dir, name, body) => write(path.join(dir, name, 'SKILL.md'), body);
  const good = (body) => ({ source: 'x/y', sourceType: 'github', skillPath: 'skills/s/SKILL.md', computedHash: sha256(Buffer.from(body)) });
  skill(oc, 's-ok', 'ok\n');
  skill(oc, 's-drift', 'edited\n');
  skill(oc, 's-shadow', 'shadow edited\n'); // first root wins, even if a later root matches
  skill(path.join(fac, '.opencode', 'skills'), 's-shadow', 'shadow\n');
  skill(path.join(fac, '.opencode', 'skills'), 's-fac', 'fac\n');
  skill(path.join(home, '.claude', 'plugins', 'marketplaces', 'm1', 'skills'), 's-mkt', 'mkt\n');
  skill(path.join(home, '.claude', 'plugins', 'marketplaces', '.hidden', 'skills'), 's-hidden', 'hidden\n');
  skill(path.join(home, '.claude', 'skills', 'synced', 'x'), 's-sync', 'sync\n');
  const skills = {
    's-ok': good('ok\n'), 's-drift': good('ok\n'), 's-shadow': good('shadow\n'), 's-fac': good('fac\n'),
    's-mkt': good('mkt\n'), 's-hidden': good('hidden\n'), 's-sync': good('sync\n'), 's-missing': good('m\n'),
    's-skip': { source: 'opencode', sourceType: 'builtin', skillPath: null, computedHash: null },
  };
  write(path.join(fac, 'agents', 'skills-lock.json'), JSON.stringify({ version: 1, skills }));
  // Synced project: copies + manifest, as --sync would leave it.
  const files = {};
  for (const [rel, src] of Object.entries(plan(fac))) {
    const buf = fs.readFileSync(src);
    write(path.join(prj, ...rel.split('/')), buf);
    files[rel] = sha256(buf);
  }
  write(path.join(prj, MANIFEST), JSON.stringify({ factorySha: factorySha(fac), files }));
  const env = { ...process.env, HOME: home, USERPROFILE: home, OPENCODE_SKILLS_DIR: oc };
  return { root, fac, prj, home, oc, env, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

const run = (f, args) => spawnSync(process.execPath, [path.join(f.fac, 'bin', 'factory-init.mjs'), ...args], { encoding: 'utf8', env: f.env });

function treeHash(dir) {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const p = path.join(d, e.name);
      const st = fs.statSync(p);
      if (e.isDirectory()) { out.push(`D ${p} ${st.mtimeMs}`); walk(p); }
      else out.push(`F ${p} ${st.mtimeMs} ${sha256(fs.readFileSync(p))}`);
    }
  };
  walk(dir);
  return sha256(out.join('\n'));
}

const section = (stdout, name) => {
  const lines = stdout.split('\n');
  const start = lines.indexOf(`== ${name} ==`);
  const end = lines.findIndex((l, i) => i > start && l.startsWith('=='));
  return lines.slice(start + 1, end < 0 ? undefined : end);
};
const statusLines = (lines) => lines.filter((l) => /^(OK|SKIP|MISSING|DRIFT) /.test(l) || l.startsWith('summary:'));

test('parseArgs', () => {
  assert.deepEqual(parseArgs(['--check']), { mode: '--check', project: path.resolve('.'), error: null });
  assert.equal(parseArgs(['--check', 'p']).project, path.resolve('p'));
  assert.equal(parseArgs(['p', '--check']).project, path.resolve('p'));
  assert.equal(parseArgs(['--help']).mode, '--help');
  assert.equal(parseArgs(['-h', '--bogus']).mode, '--help');
  assert.match(parseArgs([]).error, /missing mode/);
  assert.match(parseArgs(['p']).error, /missing mode/);
  for (const f of ['--sync', '--hook', '--install-tools', '--global', '--bogus']) assert.match(parseArgs(['--check', f]).error, /unknown option/);
  assert.match(parseArgs(['--check', '--check']).error, /only one mode/);
  assert.match(parseArgs(['--check', 'a', 'b']).error, /unexpected argument/);
});

test('sha256 and LF/CRLF hash compare', () => {
  assert.equal(sha256('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.ok(hashMatches(Buffer.from(LF), LF_SHA));
  assert.ok(hashMatches(Buffer.from(LF.replaceAll('\n', '\r\n')), LF_SHA));
  assert.ok(!hashMatches(Buffer.from('line one\nline 2\n'), LF_SHA));
  // Spike fixtures: same LF hash on LF and CRLF checkouts.
  for (const d of ['eol', 'eol-lf']) {
    const p = path.join(BIN, '..', 'spike', 'fixtures', d, 'plain.txt');
    if (fs.existsSync(p)) assert.ok(hashMatches(fs.readFileSync(p), LF_SHA), p);
  }
});

test('versions', () => {
  assert.deepEqual(parseVersion('rtk 1.3.0'), [1, 3, 0]);
  assert.deepEqual(parseVersion('v22.11.0'), [22, 11, 0]);
  assert.deepEqual(parseVersion('git version 2.43.0.windows.1'), [2, 43, 0]);
  assert.equal(parseVersion('nope'), null);
  assert.equal(cmpVersion([1, 2, 0], [1, 3, 0]), -1);
  assert.equal(cmpVersion([1, 3, 0], [1, 3, 0]), 0);
  assert.equal(cmpVersion([22, 0, 0], [9, 9, 9]), 1);
});

test('checkTools: required fails, optional warns, pins compared', () => {
  const f = fixture();
  try {
    write(path.join(f.fac, 'tools.lock.json'), JSON.stringify({ tools: {
      node: { required: true, min: '22.0.0' }, git: { required: true }, rtk: { required: false, version: '1.3.0' },
    } }));
    const levels = (probe) => Object.fromEntries(checkTools(f.fac, probe).map((i) => [i.line.split(' ')[1], i.level]));
    assert.deepEqual(levels((c) => (c === 'git' ? 'git version 2.40.0' : 'rtk 1.3.0')), { node: 'ok', git: 'ok', rtk: 'ok' });
    assert.deepEqual(levels(() => null), { node: 'ok', git: 'fail', rtk: 'warn' });
    assert.deepEqual(levels((c) => (c === 'git' ? 'git version 2.40.0' : 'rtk 1.2.0')), { node: 'ok', git: 'ok', rtk: 'warn' });
    const missing = checkTools(f.fac, () => null).find((i) => i.line.includes('rtk'));
    assert.match(missing.fix, /--install-tools/);
  } finally { f.cleanup(); }
});

test('readManifest', () => {
  const f = fixture();
  try {
    assert.equal(typeof readManifest(f.prj).files, 'object');
    fs.writeFileSync(path.join(f.prj, MANIFEST), '{not json');
    assert.equal(readManifest(f.prj), null);
    fs.rmSync(path.join(f.prj, MANIFEST));
    assert.equal(readManifest(f.prj), null);
  } finally { f.cleanup(); }
});

test('CLI usage errors exit 2', () => {
  const f = fixture();
  try {
    for (const args of [[], ['--sync', f.prj], ['--check', '--hook'], ['--install-tools'], ['--check', path.join(f.root, 'nope')]]) {
      const r = run(f, args);
      assert.equal(r.status, 2, args.join(' '));
      assert.match(r.stderr, /factory-init:/);
    }
    assert.equal(run(f, ['--help']).status, 0);
  } finally { f.cleanup(); }
});

test('--check performs no writes (tree hash identical) and reports drift', () => {
  const f = fixture();
  try {
    // Make the project drift in every manifest way.
    fs.writeFileSync(path.join(f.prj, '.opencode', 'agents', 'pm.md'), 'user edit\n');
    fs.rmSync(path.join(f.prj, '.opencode', 'commands', 'c.md'));
    fs.writeFileSync(path.join(f.fac, 'opencode.json'), '{"changed":true}\n');
    const before = treeHash(f.root);
    const r = run(f, ['--check', f.prj]);
    assert.equal(treeHash(f.root), before, 'check must not write');
    assert.equal(r.status, 1, r.stdout + r.stderr);
    const m = section(r.stdout, 'manifest').join('\n');
    assert.match(m, /MODIFIED \.opencode\/agents\/pm\.md\n {2}fix: node -e .*COPYFILE_EXCL.*\n {2}then: node .*--sync/);
    assert.doesNotMatch(m, /&&/);
    assert.match(m, /MISSING \.opencode\/commands\/c\.md\n {2}fix: node .*factory-init\.mjs --sync/);
    assert.match(m, /STALE \.opencode\/opencode\.json\n {2}fix: /);
    // Every failing line carries a fix.
    const lines = r.stdout.split('\n');
    lines.forEach((l, i) => { if (/^(NO_MANIFEST|STALE|MISSING|MODIFIED|DRIFT|TOOL_)/.test(l)) assert.match(lines[i + 1], /^ {2}fix: /, l); });
  } finally { f.cleanup(); }
});

test('--check clean project exits 0; no manifest fails', () => {
  const f = fixture();
  try {
    // Drop the skill entries that are drifted/missing on purpose.
    const lockPath = path.join(f.fac, 'agents', 'skills-lock.json');
    const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    for (const k of ['s-drift', 's-shadow', 's-hidden', 's-missing']) delete lock.skills[k];
    fs.writeFileSync(lockPath, JSON.stringify(lock));
    const r = run(f, ['--check', f.prj]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    fs.rmSync(path.join(f.prj, MANIFEST));
    const r2 = run(f, ['--check', f.prj]);
    assert.equal(r2.status, 1);
    assert.match(r2.stdout, /NO_MANIFEST/);
  } finally { f.cleanup(); }
});

test('skills: CRLF copy of an LF-locked skill is OK', () => {
  const f = fixture();
  try {
    fs.writeFileSync(path.join(f.oc, 's-ok', 'SKILL.md'), 'ok\r\n');
    assert.ok(section(run(f, ['--check', f.prj]).stdout, 'skills').includes('OK s-ok'));
  } finally { f.cleanup(); }
});

const py = spawnSync('python3', ['--version']).status === 0 ? 'python3' : null;
test('parity with python bin/skills-verify', { skip: !py && 'python3 not found' }, () => {
  const f = fixture();
  try {
    const p = spawnSync(py, [path.join(f.fac, 'bin', 'skills-verify')], { encoding: 'utf8', env: f.env });
    const n = run(f, ['--check', f.prj]);
    const pyLines = statusLines(p.stdout.split('\n'));
    assert.deepEqual(statusLines(section(n.stdout, 'skills')), pyLines);
    // The fixture covers every status and root.
    for (const s of ['OK s-ok', 'OK s-fac', 'OK s-mkt', 'OK s-sync', 'SKIP s-skip', 'MISSING s-missing', 'MISSING s-hidden', 'DRIFT s-drift', 'DRIFT s-shadow']) {
      assert.ok(pyLines.some((l) => l.startsWith(s)), s);
    }
    assert.equal(p.status, 1);
    assert.equal(n.status, 1);
  } finally { f.cleanup(); }
});

test('parity on the real factory lock and this machine', { skip: !py && 'python3 not found' }, () => {
  const p = spawnSync(py, [path.join(BIN, 'skills-verify')], { encoding: 'utf8' });
  const n = spawnSync(process.execPath, [path.join(BIN, 'factory-init.mjs'), '--check', os.tmpdir()], { encoding: 'utf8' });
  assert.deepEqual(statusLines(section(n.stdout, 'skills')), statusLines(p.stdout.split('\n')));
});

test('q: POSIX single quotes, win32 double quotes', () => {
  assert.equal(q('/a/b-c.md', false), '/a/b-c.md');
  assert.equal(q('/a b/$x`y`', false), "'/a b/$x`y`'");
  assert.equal(q("/it's", false), "'/it'\\''s'");
  assert.equal(q('C:\\a\\b.md', true), 'C:\\a\\b.md');
  assert.equal(q('C:\\a b\\$x', true), '"C:\\a b\\$x"');
  assert.equal(q('a"b c', true), '"a\\"b c"');
  // Round-trip through a real POSIX shell.
  if (process.platform !== 'win32') {
    for (const s of ["a b", "$HOME", "`id`", "it's", 'q"x', "a\\b"]) {
      assert.equal(spawnSync('sh', ['-c', `printf %s ${q(s, false)}`], { encoding: 'utf8' }).stdout, s);
    }
  }
});

test('MODIFIED fix renames to .bak and refuses to overwrite one', () => {
  const f = fixture();
  try {
    const pm = path.join(f.prj, '.opencode', 'agents', 'pm.md');
    fs.writeFileSync(pm, 'user edit\n');
    const [bak] = checkManifest(f.fac, f.prj).find((i) => i.line.startsWith('MODIFIED')).fix;
    const argv = bak.match(/^node -e "(.*)" (.*)$/);
    const go = () => spawnSync(process.execPath, ['-e', argv[1], argv[2].replace(/^["']|["']$/g, '')], { encoding: 'utf8' });
    assert.equal(go().status, 0);
    assert.equal(fs.readFileSync(`${pm}.bak`, 'utf8'), 'user edit\n');
    assert.ok(!fs.existsSync(pm));
    fs.writeFileSync(pm, 'second edit\n');
    assert.notEqual(go().status, 0);
    assert.equal(fs.readFileSync(`${pm}.bak`, 'utf8'), 'user edit\n');
  } finally { f.cleanup(); }
});

test('manifest: directory at a file path is MISSING, orphan keys warn', () => {
  const f = fixture();
  try {
    const c = path.join(f.prj, '.opencode', 'commands', 'c.md');
    fs.rmSync(c); fs.mkdirSync(c);
    const mp = path.join(f.prj, MANIFEST);
    const m = JSON.parse(fs.readFileSync(mp, 'utf8'));
    m.files['.opencode/agents/gone.md'] = 'x';
    fs.writeFileSync(mp, JSON.stringify(m));
    const items = checkManifest(f.fac, f.prj);
    assert.ok(items.some((i) => i.level === 'fail' && i.line === 'MISSING .opencode/commands/c.md (not a file)'));
    assert.ok(items.some((i) => i.level === 'warn' && i.line.startsWith('ORPHAN .opencode/agents/gone.md')));
    assert.ok(!items.some((i) => i.line.startsWith('ERROR')));
    // Orphan alone does not fail.
    fs.rmdirSync(c); fs.writeFileSync(c, 'c\n');
    assert.ok(!checkManifest(f.fac, f.prj).some((i) => i.level === 'fail'));
  } finally { f.cleanup(); }
});

test('skills: names with a separator or .. are lock errors', () => {
  const f = fixture();
  try {
    const lockPath = path.join(f.fac, 'agents', 'skills-lock.json');
    const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    for (const n of ['../evil', 'a/b', 'a\\b', '..']) lock.skills[n] = lock.skills['s-ok'];
    fs.writeFileSync(lockPath, JSON.stringify(lock));
    const errs = checkSkills(f.fac, f.home, f.env).filter((i) => i.line.startsWith('LOCK_ERROR'));
    assert.equal(errs.length, 4);
    assert.ok(errs.every((i) => i.level === 'fail' && i.fix));
  } finally { f.cleanup(); }
});

test('checkTools: edition noted as not verifiable', () => {
  const f = fixture();
  try {
    write(path.join(f.fac, 'tools.lock.json'), JSON.stringify({ tools: { rtk: { required: false, edition: 'rtk-oss', version: '1.3.0' } } }));
    assert.equal(checkTools(f.fac, () => 'rtk 1.3.0')[0].line, 'OK rtk 1.3.0 (edition rtk-oss not verifiable)');
  } finally { f.cleanup(); }
});

test('CLI launched through a symlinked dir and file still runs', () => {
  const f = fixture();
  try {
    const linkDir = path.join(f.root, 'linkbin'), linkFile = path.join(f.root, 'fi.mjs');
    try {
      fs.symlinkSync(path.join(f.fac, 'bin'), linkDir, 'junction');
      fs.symlinkSync(path.join(f.fac, 'bin', 'factory-init.mjs'), linkFile);
    } catch (e) {
      if (process.platform === 'win32' && e.code === 'EPERM') return; // no symlink privilege
      throw e;
    }
    for (const s of [path.join(linkDir, 'factory-init.mjs'), linkFile]) {
      const r = spawnSync(process.execPath, [s, '--bogus'], { encoding: 'utf8', env: f.env });
      assert.equal(r.status, 2, s);
      assert.match(r.stderr, /unknown option: --bogus/);
    }
  } finally { f.cleanup(); }
});
