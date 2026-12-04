#!/usr/bin/env node
// BOOT-000 spike: OpenCode probes in a throwaway project with fake HOME/XDG dirs. No model call is made:
// `opencode debug agents --standalone` loads config, plugins and MCP servers, then exits.
// Usage: node spike/opencode-e2e.mjs <label>   (prints RESULT lines; never fails the job)
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.dirname(here);
const label = process.argv[2] || 'run';
const win = process.platform === 'win32';
const T = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP || os.tmpdir(), `oc-${label}-`));
const H = path.join(T, 'home'), P = path.join(T, 'proj');
const result = (k, v) => console.log(`RESULT ${label} ${k} = ${typeof v === 'string' ? v : JSON.stringify(v)}`);
const env = { ...process.env, HOME: H, USERPROFILE: H, XDG_CONFIG_HOME: path.join(H, '.config'), XDG_DATA_HOME: path.join(H, '.local', 'share'),
  XDG_STATE_HOME: path.join(H, '.local', 'state'), XDG_CACHE_HOME: path.join(H, '.cache'), XDG_RUNTIME_DIR: path.join(H, 'run'), npm_config_cache: path.join(T, 'npmcache') };
for (const d of [H, env.XDG_RUNTIME_DIR, P]) fs.mkdirSync(d, { recursive: true });
function sh(cmd, args, timeout = 240000) {
  const t0 = Date.now();
  const r = spawnSync(cmd, args, { cwd: P, env, encoding: 'utf8', shell: win, timeout });
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  console.log(`\n$ ${cmd} ${args.join(' ')}  [rc=${r.status} ${Date.now() - t0}ms${r.error ? ' err=' + r.error.code : ''}]\n${out.slice(-1200)}`);
  return { ...r, out, ms: Date.now() - t0 };
}
const fwd = (p) => p.split(path.sep).join('/');

// Project: root opencode.json (legacy shape) + .opencode/opencode.json (v2 shape), same agent key in both.
fs.mkdirSync(path.join(P, '.opencode', 'plugins'), { recursive: true });
fs.writeFileSync(path.join(P, 'opencode.json'), JSON.stringify({
  plugin: ['@dietrichgebert/ponytail@5.3.3'],
  mcp: { legacy: { type: 'local', command: ['node', fwd(path.join(here, 'mcpmarker.mjs')), fwd(path.join(T, 'marker-legacy.log'))], enabled: true } },
  agent: { prec: { description: 'prec-from-root', mode: 'subagent', prompt: 'x' } },
}));
fs.writeFileSync(path.join(P, '.opencode', 'opencode.json'), JSON.stringify({
  mcp: { servers: {
    marker: { type: 'local', command: ['node', fwd(path.join(here, 'mcpmarker.mjs')), fwd(path.join(T, 'marker-v2.log'))] },
    cgnpx: { type: 'local', command: ['npx', '-y', '@colbymchenry/codegraph@1.6.7', 'serve', '--mcp'] },
  } },
  agent: { prec: { description: 'prec-from-dot', mode: 'subagent', prompt: 'x' } },
}));
// factory-sync.js: OpenCode 2.x plugin shape; runs the sync probe at module load (before agent discovery).
const probe = fwd(path.join(here, 'sync-probe.mjs'));
fs.writeFileSync(path.join(P, '.opencode', 'plugins', 'factory-sync.js'), `// spike trigger
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
const t0 = Date.now();
const r = spawnSync('node', [${JSON.stringify(probe)}, '--sync', ${JSON.stringify(fwd(repo))}, process.cwd(), '--hook'], { encoding: 'utf8' });
fs.writeFileSync(${JSON.stringify(fwd(path.join(T, 'factory-sync.log')))}, JSON.stringify({ rc: r.status, err: r.error?.code ?? null, ms: Date.now() - t0, out: (r.stdout || '').slice(0, 300), runtime: typeof Bun !== 'undefined' ? 'bun' : 'node' }));
export default { id: 'factory-sync', setup: async () => ({}) };
`);
sh('git', ['init', '-q']);
sh('git', ['-c', 'user.name=s', '-c', 'user.email=s@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'init']);

result('opencode_version', sh('opencode', ['--version']).out.trim().split('\n').pop());
const paths = sh('opencode', ['debug', 'paths']);
const cfg = sh('opencode', ['debug', 'config', '--standalone']);
result('legacy_mcp_normalized', /"servers"[\s\S]*"legacy"[\s\S]*"disabled": false/.test(cfg.out));
result('legacy_plugin_key_normalized', /"plugins": \[\s*"@dietrichgebert\/ponytail@5.3.3"/.test(cfg.out));
result('config_order', [...cfg.out.matchAll(/"path": "([^"]+)"/g)].map((m) => m[1].replace(T, '<T>')));

// Pre-warm the npx cache so the cgnpx server can connect within the short debug session.
sh('npx', ['-y', '@colbymchenry/codegraph@1.6.7', '--version']);
const ag = sh('opencode', ['debug', 'agents', '--standalone']);
result('agents_rc', ag.status);
result('prec_winner', (ag.out.match(/prec-from-[a-z]+/) || ['none'])[0]);
result('synced_agent_count', (ag.out.match(/"id": "[a-z-]+"/g) || []).filter((s) => /architect|backend|qa|pm/.test(s)).length);
let fsl = 'missing'; try { fsl = JSON.parse(fs.readFileSync(path.join(T, 'factory-sync.log'), 'utf8')); } catch {}
result('factory_sync_plugin', fsl);
for (const f of ['marker-legacy.log', 'marker-v2.log']) result(`mcp_${f}`, fs.existsSync(path.join(T, f)) ? fs.readFileSync(path.join(T, f), 'utf8').trim() : 'not spawned');
const logDir = (paths.out.match(/^log\s+(.+)$/m) || [])[1]?.trim();
let log = ''; try { log = fs.readdirSync(logDir).map((f) => fs.readFileSync(path.join(logDir, f), 'utf8')).join('\n'); } catch (e) { result('log_read', 'ERR ' + e.message); }
for (const l of log.split(/\r?\n/).filter((l) => /mcp|plugin|cgnpx|codegraph/i.test(l) && !/watcher/.test(l))) result('log', l.replace(/^timestamp=\S+ /, '').slice(0, 260));
// Second start: hook-mode no-op path must not rewrite anything.
sh('opencode', ['debug', 'agents', '--standalone']);
try { result('factory_sync_second_start', JSON.parse(fs.readFileSync(path.join(T, 'factory-sync.log'), 'utf8'))); } catch {}
console.log(`\nSPIKE TMP ${T}`);
