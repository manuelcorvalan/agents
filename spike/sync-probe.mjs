#!/usr/bin/env node
// BOOT-000 spike: minimal stand-in for factory-init.mjs --sync/--check/--hook (Node stdlib only).
// Usage:
//   node sync-probe.mjs --sync  <factoryDir> <projectDir> [--hook]
//   node sync-probe.mjs --check <factoryDir> <projectDir>
//   node sync-probe.mjs --eol <file> <expectedSha256>
//   node sync-probe.mjs --self-test
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const MANIFEST = '.opencode/.factory-manifest.json';
const SOURCES = [['agents', '.opencode/agents'], ['commands', '.opencode/commands']];

function factorySha(factory) {
  try { return execFileSync('git', ['-C', factory, 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); }
  catch { return 'nogit'; }
}

// Planned file set: project-relative path (always '/') -> source absolute path.
function plan(factory) {
  const out = {};
  for (const [src, dst] of SOURCES) {
    const dir = path.join(factory, src);
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) if (f.endsWith('.md')) out[`${dst}/${f}`] = path.join(dir, f);
  }
  return out;
}

function readManifest(project) {
  try { return JSON.parse(fs.readFileSync(path.join(project, MANIFEST), 'utf8')); } catch { return null; }
}

function sync(factory, project, hook) {
  const t0 = process.hrtime.bigint();
  const fsha = factorySha(factory);
  const files = plan(factory);
  const old = readManifest(project);
  const next = { factorySha: fsha, files: {} };
  const report = { written: 0, unchanged: 0, modified: [] };
  for (const [rel, src] of Object.entries(files)) {
    const dst = path.join(project, rel);
    const buf = fs.readFileSync(src);
    const want = sha(buf);
    const onDisk = fs.existsSync(dst) ? sha(fs.readFileSync(dst)) : null;
    const owned = old?.files?.[rel];
    if (onDisk === want) { report.unchanged++; next.files[rel] = want; continue; }
    // Hook mode writes only files it owns and that the user did not edit.
    if (onDisk !== null && (!owned || onDisk !== owned)) {
      report.modified.push(rel);
      if (owned) next.files[rel] = owned;
      if (hook || owned) continue;
    }
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.writeFileSync(dst, buf);
    next.files[rel] = want; report.written++;
  }
  const changed = JSON.stringify(old) !== JSON.stringify(next);
  if (changed) {
    fs.mkdirSync(path.join(project, '.opencode'), { recursive: true });
    fs.writeFileSync(path.join(project, MANIFEST), JSON.stringify(next, null, 1) + '\n');
  }
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  console.log(JSON.stringify({ mode: hook ? 'sync-hook' : 'sync', factorySha: fsha, ...report, manifestWritten: changed, internalMs: +ms.toFixed(2) }));
  return 0;
}

function check(factory, project) {
  const m = readManifest(project);
  const problems = [];
  if (!m) problems.push('NO_MANIFEST');
  else {
    if (m.factorySha !== factorySha(factory)) problems.push('STALE_FACTORY_SHA');
    for (const [rel, src] of Object.entries(plan(factory))) {
      const dst = path.join(project, rel);
      if (!fs.existsSync(dst)) { problems.push(`MISSING ${rel}`); continue; }
      const d = sha(fs.readFileSync(dst));
      if (d !== m.files[rel]) problems.push(`MODIFIED ${rel}`);
      else if (d !== sha(fs.readFileSync(src))) problems.push(`STALE ${rel}`);
    }
  }
  console.log(JSON.stringify({ mode: 'check', ok: problems.length === 0, problems }));
  return problems.length ? 1 : 0;
}

function eol(file, expected) {
  const buf = fs.readFileSync(file);
  const got = sha(buf);
  console.log(JSON.stringify({ mode: 'eol', file, hasCRLF: buf.includes('\r\n'), sha256: got, matchesLF: got === expected }));
  return 0;
}

function selfTest() {
  if (sha('abc') !== 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad') throw new Error('sha256 self-check failed');
  const tmp = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP || process.env.TMPDIR || '/tmp', 'syncprobe-'));
  const fac = path.join(tmp, 'f'), prj = path.join(tmp, 'p');
  fs.mkdirSync(path.join(fac, 'agents'), { recursive: true }); fs.mkdirSync(prj);
  fs.writeFileSync(path.join(fac, 'agents', 'a.md'), 'A\n');
  const log = console.log; console.log = () => {};
  try {
    sync(fac, prj, false);
    if (check(fac, prj) !== 0) throw new Error('check after sync must pass');
    fs.writeFileSync(path.join(prj, '.opencode/agents/a.md'), 'user edit\n');
    sync(fac, prj, true);
    if (fs.readFileSync(path.join(prj, '.opencode/agents/a.md'), 'utf8') !== 'user edit\n') throw new Error('hook overwrote a user edit');
    if (check(fac, prj) !== 1) throw new Error('check must flag MODIFIED');
  } finally { console.log = log; fs.rmSync(tmp, { recursive: true, force: true }); }
  console.log('SELF-TEST PASS');
  return 0;
}

const [mode, a, b, c] = process.argv.slice(2);
const run = {
  '--sync': () => sync(path.resolve(a), path.resolve(b), c === '--hook'),
  '--check': () => check(path.resolve(a), path.resolve(b)),
  '--eol': () => eol(a, b),
  '--self-test': selfTest,
}[mode];
if (!run) { console.error('usage: see header'); process.exit(2); }
process.exit(run());
