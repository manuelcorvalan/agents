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
  GITIGNORE_LINES,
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
  for (const f of ['--hook', '--install-tools', '--global', '--bogus']) assert.match(parseArgs(['--check', f]).error, /unknown option/);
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
    for (const args of [[], ['--sync', '--hook', f.prj], ['--check', '--hook'], ['--install-tools'], ['--check', path.join(f.root, 'nope')]]) {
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

// ---------------------------------------------------------------------------
// --sync (BOOT-003)
// ---------------------------------------------------------------------------
// Factory with every --sync input, a fresh project, and a skills lock that --check passes.
function syncFixture() {
  const f = fixture();
  write(path.join(f.fac, '.opencode', 'plugins', 'p.js'), 'export default {}\n');
  write(path.join(f.fac, '.opencode', 'skills', 's-fac', 'references', 'r.md'), 'ref\n');
  write(path.join(f.fac, '.env.example'), 'KEY=example\n');
  write(path.join(f.fac, 'templates', 'prd.md'), 'prd\n');
  write(path.join(f.fac, 'templates', 'envrc'), 'dotenv_if_exists\n');
  const lockPath = path.join(f.fac, 'agents', 'skills-lock.json');
  const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
  for (const k of ['s-drift', 's-shadow', 's-hidden', 's-missing']) delete lock.skills[k];
  fs.writeFileSync(lockPath, JSON.stringify(lock));
  f.p2 = path.join(f.root, 'p2');
  fs.mkdirSync(f.p2);
  return f;
}

function lsTree(dir) {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      out.push([p, fs.lstatSync(p)]);
      if (e.isDirectory()) walk(p);
    }
  };
  walk(dir);
  return out;
}

const counts = (stdout) => stdout.match(/^sync: (\d+) written, (\d+) removed/m)?.slice(1).map(Number);

test('--sync: fresh project gets copies, manifest, user files; second run writes 0; --check exits 0', () => {
  const f = syncFixture();
  try {
    const homeBefore = treeHash(f.home);
    const facBefore = treeHash(f.fac);
    const r = run(f, ['--sync', f.p2]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const owned = plan(f.fac);
    assert.ok('.opencode/plugins/p.js' in owned && '.opencode/skills/s-fac/references/r.md' in owned);
    for (const [rel, src] of Object.entries(owned)) assert.deepEqual(fs.readFileSync(path.join(f.p2, ...rel.split('/'))), fs.readFileSync(src), rel);
    // AC-2: manifest lists every owned path with its sha256; non-git factory -> 'nogit'.
    const m = readManifest(f.p2);
    assert.equal(m.factorySha, 'nogit');
    assert.deepEqual(Object.keys(m.files), Object.keys(owned));
    for (const [rel, src] of Object.entries(owned)) assert.equal(m.files[rel], sha256(fs.readFileSync(src)));
    // AC-3: user files created.
    assert.equal(fs.readFileSync(path.join(f.p2, '.env'), 'utf8'), 'KEY=example\n');
    assert.equal(fs.readFileSync(path.join(f.p2, 'templates', 'prd.md'), 'utf8'), 'prd\n');
    assert.ok(!fs.existsSync(path.join(f.p2, 'templates', 'envrc')));
    assert.equal(fs.existsSync(path.join(f.p2, '.envrc')), process.platform !== 'win32');
    // AC-6: no symlinks; no temp files left behind.
    for (const [p, st] of lsTree(f.root)) {
      assert.ok(!st.isSymbolicLink(), `symlink ${p}`);
      assert.doesNotMatch(p, /factory-tmp/);
    }
    // AC-7: nothing outside the project (fake HOME and factory untouched, no ~/.config/opencode).
    assert.equal(treeHash(f.home), homeBefore);
    assert.equal(treeHash(f.fac), facBefore);
    assert.ok(!fs.existsSync(path.join(f.home, '.config', 'opencode')));
    // AC-8 + AC-4: second run writes nothing, .gitignore lines appear once.
    const [w1] = counts(r.stdout);
    assert.ok(w1 > 0);
    const before = treeHash(f.p2);
    const r2 = run(f, ['--sync', f.p2]);
    assert.equal(r2.status, 0, r2.stdout);
    assert.deepEqual(counts(r2.stdout), [0, 0], r2.stdout);
    assert.equal(treeHash(f.p2), before);
    const gi = fs.readFileSync(path.join(f.p2, '.gitignore'), 'utf8').split('\n');
    for (const l of GITIGNORE_LINES) assert.equal(gi.filter((x) => x === l).length, 1, l);
    // AC-10
    const c = run(f, ['--check', f.p2]);
    assert.equal(c.status, 0, c.stdout);
  } finally { f.cleanup(); }
});

test('--sync: pre-existing user files are never rewritten', () => {
  const f = syncFixture();
  try {
    const env = Buffer.from('SECRET=mine\r\nno newline');
    write(path.join(f.p2, '.env'), env);
    write(path.join(f.p2, 'templates', 'own.md'), 'own\n');
    write(path.join(f.p2, '.envrc'), 'use nix\n');
    write(path.join(f.p2, '.gitignore'), 'node_modules/\r\n/.env');
    assert.equal(run(f, ['--sync', f.p2]).status, 0);
    assert.deepEqual(fs.readFileSync(path.join(f.p2, '.env')), env);
    assert.deepEqual(fs.readdirSync(path.join(f.p2, 'templates')), ['own.md']);
    assert.equal(fs.readFileSync(path.join(f.p2, '.envrc'), 'utf8'), 'use nix\n');
    const gi = fs.readFileSync(path.join(f.p2, '.gitignore'), 'utf8');
    assert.ok(gi.startsWith('node_modules/\r\n/.env\r\n'), JSON.stringify(gi));
    assert.equal(gi.split('\r\n').filter((l) => l === '/.env').length, 1);
    assert.doesNotMatch(gi.replaceAll('\r\n', ''), /\n/); // user's CRLF kept
  } finally { f.cleanup(); }
});

test('--sync: MODIFIED and unowned files are kept, stale owned updated, orphans handled', () => {
  const f = syncFixture();
  try {
    assert.equal(run(f, ['--sync', f.p2]).status, 0);
    const mp = path.join(f.p2, MANIFEST);
    const m = JSON.parse(fs.readFileSync(mp, 'utf8'));
    m.files['.opencode/agents/gone.md'] = sha256('gone\n');
    m.files['.opencode/agents/edited-gone.md'] = sha256('gone\n');
    m.files['.opencode/agents/sub/old.md'] = sha256('old\n');
    m.files['../outside.md'] = sha256('x\n');
    fs.writeFileSync(mp, JSON.stringify(m));
    write(path.join(f.p2, '.opencode', 'agents', 'gone.md'), 'gone\n');
    write(path.join(f.p2, '.opencode', 'agents', 'edited-gone.md'), 'user edit\n');
    write(path.join(f.p2, '.opencode', 'agents', 'sub', 'old.md'), 'old\n');
    write(path.join(f.root, 'outside.md'), 'x\n');
    write(path.join(f.p2, '.opencode', 'agents', 'pm.md'), 'user edit\n'); // owned, modified
    write(path.join(f.fac, 'commands', 'c.md'), 'c v2\n'); // owned, stale
    write(path.join(f.fac, 'agents', 'new.md'), 'new\n'); // new owned path, but the user already has one
    write(path.join(f.p2, '.opencode', 'agents', 'new.md'), 'mine\n');
    const r = run(f, ['--sync', f.p2]);
    assert.equal(r.status, 1, r.stdout);
    const a = (n) => fs.readFileSync(path.join(f.p2, '.opencode', 'agents', n), 'utf8');
    assert.equal(a('pm.md'), 'user edit\n');
    assert.equal(a('new.md'), 'mine\n');
    assert.match(r.stdout, /MODIFIED \.opencode\/agents\/pm\.md \(not overwritten\)\n {2}fix: node -e .*COPYFILE_EXCL.*\n {2}then: node .*--sync/);
    assert.match(r.stdout, /MODIFIED \.opencode\/agents\/new\.md/);
    assert.equal(fs.readFileSync(path.join(f.p2, '.opencode', 'commands', 'c.md'), 'utf8'), 'c v2\n');
    assert.ok(!fs.existsSync(path.join(f.p2, '.opencode', 'agents', 'gone.md')));
    assert.ok(!fs.existsSync(path.join(f.p2, '.opencode', 'agents', 'sub')), 'empty orphan dir pruned');
    assert.equal(a('edited-gone.md'), 'user edit\n');
    assert.match(r.stdout, /WARN ORPHAN \.opencode\/agents\/edited-gone\.md \(modified, not removed\)/);
    assert.ok(fs.existsSync(path.join(f.root, 'outside.md')));
    assert.deepEqual(counts(r.stdout), [2, 2], r.stdout); // c.md + manifest; gone.md + sub/old.md
    const m2 = readManifest(f.p2);
    assert.equal(m2.files['.opencode/agents/pm.md'], m.files['.opencode/agents/pm.md'], 'MODIFIED keeps old hash');
    assert.ok(!('.opencode/agents/new.md' in m2.files));
    assert.ok('.opencode/agents/edited-gone.md' in m2.files && !('.opencode/agents/gone.md' in m2.files));
    // --check agrees: same MODIFIED paths, orphan only warns.
    const c = section(run(f, ['--check', f.p2]).stdout, 'manifest').join('\n');
    assert.match(c, /^MODIFIED \.opencode\/agents\/pm\.md$/m);
    assert.match(c, /^MODIFIED \.opencode\/agents\/new\.md$/m);
    assert.doesNotMatch(c, /STALE|MISSING/);
    // After the .bak fix, --sync restores the file and the project is clean.
    for (const n of ['pm.md', 'new.md']) fs.renameSync(path.join(f.p2, '.opencode', 'agents', n), path.join(f.p2, '.opencode', 'agents', `${n}.bak`));
    assert.equal(run(f, ['--sync', f.p2]).status, 0);
    assert.equal(a('pm.md'), 'pm\n');
  } finally { f.cleanup(); }
});

test('--sync: symlinked .opencode pointing outside the project is not written through', () => {
  const f = syncFixture();
  try {
    const out = path.join(f.home, '.config', 'opencode');
    fs.mkdirSync(out, { recursive: true });
    try { fs.symlinkSync(out, path.join(f.p2, '.opencode'), 'junction'); } catch (e) {
      if (process.platform === 'win32' && e.code === 'EPERM') return;
      throw e;
    }
    const r = run(f, ['--sync', f.p2]);
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stdout, /resolves outside the project/);
    assert.deepEqual(fs.readdirSync(out), []);
  } finally { f.cleanup(); }
});

const hasGit = spawnSync('git', ['--version']).status === 0;
test('--sync: warns when .env is not git-ignored', { skip: !hasGit && 'git not found' }, () => {
  const f = syncFixture();
  try {
    assert.equal(spawnSync('git', ['init', '-q', f.p2]).status, 0);
    const r = run(f, ['--sync', f.p2]);
    assert.doesNotMatch(r.stdout, /ENV_NOT_IGNORED/);
    fs.appendFileSync(path.join(f.p2, '.gitignore'), '!/.env\n');
    const r2 = run(f, ['--sync', f.p2]);
    assert.equal(r2.status, 0);
    assert.match(r2.stdout, /WARN ENV_NOT_IGNORED/);
  } finally { f.cleanup(); }
});

test('--sync refuses the factory itself; factorySha is nogit unless the factory is a repo root', { skip: !hasGit && 'git not found' }, () => {
  const f = syncFixture();
  try {
    const r = run(f, ['--sync', f.fac]);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /factory into itself/);
    assert.equal(spawnSync('git', ['init', '-q', f.root]).status, 0); // factory nested in another repo
    assert.equal(factorySha(f.fac), 'nogit');
    const g = (...a) => spawnSync('git', ['-C', f.fac, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
    g('init', '-q'); g('add', '-A'); g('commit', '-qm', 'x');
    assert.match(factorySha(f.fac), /^[0-9a-f]{40}$/);
  } finally { f.cleanup(); }
});

test('--sync refuses an empty plan: nothing written or deleted', () => {
  const f = syncFixture();
  try {
    assert.equal(run(f, ['--sync', f.p2]).status, 0);
    for (const d of ['agents', 'commands', '.opencode', 'opencode.json']) fs.rmSync(path.join(f.fac, d), { recursive: true, force: true });
    const before = treeHash(f.p2);
    const r = run(f, ['--sync', f.p2]);
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, /ships no owned files/);
    assert.equal(treeHash(f.p2), before);
  } finally { f.cleanup(); }
});

test('--sync: .opencode symlinked into the factory checkout is never written or deleted', () => {
  const f = syncFixture();
  try {
    // Factory nested in the project (.factory layout): f.root is the project, .opencode links into the checkout.
    try { fs.symlinkSync(path.join(f.fac, '.opencode'), path.join(f.root, '.opencode'), 'junction'); } catch (e) {
      if (process.platform === 'win32' && e.code === 'EPERM') return;
      throw e;
    }
    // Manifest (read through the link) lists an unmodified orphan inside the factory: must not be deleted.
    const victim = path.join(f.fac, '.opencode', 'other', 'o.md');
    write(victim, 'o\n');
    write(path.join(f.fac, MANIFEST), JSON.stringify({ factorySha: 'x', files: { '.opencode/other/o.md': sha256('o\n') } }));
    const before = treeHash(path.join(f.fac, '.opencode'));
    const r = run(f, ['--sync', f.root]);
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stdout, /resolves outside the project/);
    assert.equal(treeHash(path.join(f.fac, '.opencode')), before);
    assert.ok(fs.existsSync(victim));
  } finally { f.cleanup(); }
});

test('--sync: invalid or escaping orphan keys only warn, never name an outside path', () => {
  const f = syncFixture();
  try {
    assert.equal(run(f, ['--sync', f.p2]).status, 0);
    const out = path.join(f.root, 'ext');
    write(path.join(out, 'a.md'), 'a\n');
    try { fs.symlinkSync(out, path.join(f.p2, '.opencode', 'ext'), 'junction'); } catch (e) {
      if (process.platform === 'win32' && e.code === 'EPERM') return;
      throw e;
    }
    const mp = path.join(f.p2, MANIFEST);
    const m = JSON.parse(fs.readFileSync(mp, 'utf8'));
    m.files['.opencode/..\\..\\x'] = sha256('x\n');
    m.files['.opencode/ext/a.md'] = sha256('a\n');
    fs.writeFileSync(mp, JSON.stringify(m));
    const r = run(f, ['--sync', f.p2]);
    assert.equal(r.status, 0, r.stdout);
    assert.match(r.stdout, /WARN ORPHAN \.opencode\/\.\.\\\.\.\\x \(invalid manifest path, ignored\)/);
    assert.match(r.stdout, /WARN ORPHAN \.opencode\/ext\/a\.md \(invalid manifest path, ignored\)/);
    assert.ok(!r.stdout.includes(out), r.stdout);
    assert.equal(fs.readFileSync(path.join(out, 'a.md'), 'utf8'), 'a\n');
  } finally { f.cleanup(); }
});

test('plan: skips junk in the factory walk; uses git ls-files when the factory is a repo root', { skip: !hasGit && 'git not found' }, () => {
  const f = fixture();
  try {
    const sk = path.join(f.fac, '.opencode', 'skills', 's-fac');
    for (const n of ['.DS_Store', 'x.swp', 'x.md~', 'node_modules/m.js', '.ver']) write(path.join(sk, n), 'j\n');
    let keys = Object.keys(plan(f.fac)).filter((k) => k.startsWith('.opencode/skills/s-fac/'));
    assert.deepEqual(keys.sort(), ['.opencode/skills/s-fac/.ver', '.opencode/skills/s-fac/SKILL.md']);
    const g = (...a) => spawnSync('git', ['-C', f.fac, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
    g('init', '-q'); g('add', '.opencode/skills/s-fac/SKILL.md', '.opencode/skills/s-fac/.DS_Store', 'agents', 'commands'); g('commit', '-qm', 'x');
    keys = Object.keys(plan(f.fac));
    assert.ok(keys.includes('.opencode/skills/s-fac/.DS_Store'), 'tracked file ships');
    assert.ok(!keys.includes('.opencode/skills/s-fac/.ver') && !keys.includes('.opencode/skills/s-shadow/SKILL.md'), 'untracked files do not ship');
    assert.ok(keys.includes('.opencode/agents/pm.md'), 'non-recursive dirs still walked');
  } finally { f.cleanup(); }
});

test('plan on this factory ships tracked dotfiles', { skip: !hasGit && 'git not found' }, () => {
  const fac = path.resolve(BIN, '..');
  if (factorySha(fac) === 'nogit' || !fs.existsSync(path.join(fac, '.opencode/skills/graphify/.graphify_version'))) return;
  assert.ok('.opencode/skills/graphify/.graphify_version' in plan(fac));
});
