#!/usr/bin/env node
// BOOT-000 spike: Claude Code plugin probes in a throwaway project with a fake HOME.
// No login needed: hooks fire before auth, and model requests go to a local fake API (spike/fakeapi.mjs).
// Usage: node spike/claude-e2e.mjs <label>   (prints RESULT lines; never fails the job)
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const label = process.argv[2] || 'run';
const win = process.platform === 'win32';
const T = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP || os.tmpdir(), `cc-${label}-`));
const HOME = path.join(T, 'home'), PROJ = path.join(T, 'proj'), FACT = path.join(T, 'factory');
fs.mkdirSync(HOME, { recursive: true });
const result = (k, v) => console.log(`RESULT ${label} ${k} = ${typeof v === 'string' ? v : JSON.stringify(v)}`);

const baseEnv = { ...process.env, HOME, USERPROFILE: HOME, npm_config_cache: path.join(T, 'npmcache'), CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
function sh(cmd, args, opts = {}) {
  const t0 = Date.now();
  const r = spawnSync(cmd, args, { cwd: opts.cwd || PROJ, env: opts.env || baseEnv, encoding: 'utf8', shell: win && !opts.noShell, timeout: opts.timeout || 180000, input: opts.input ?? '' });
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  console.log(`\n$ ${cmd} ${args.join(' ')}  [rc=${r.status} ${Date.now() - t0}ms${r.error ? ' err=' + r.error.code : ''}]\n${out.slice(-1500)}`);
  return { ...r, out, ms: Date.now() - t0 };
}

// 1. Factory as a git repo, added to the project as a submodule at .factory (file protocol).
fs.cpSync(path.join(here, 'fixture', 'factory'), FACT, { recursive: true });
const gitc = ['-c', 'user.name=spike', '-c', 'user.email=spike@example.invalid', '-c', 'protocol.file.allow=always'];
sh('git', ['init', '-q'], { cwd: FACT }); sh('git', [...gitc, 'add', '-A'], { cwd: FACT }); sh('git', [...gitc, 'commit', '-qm', 'fixture'], { cwd: FACT });
fs.mkdirSync(PROJ); sh('git', ['init', '-q']);
sh('git', [...gitc, 'submodule', 'add', '-q', FACT, '.factory']);
sh('git', [...gitc, 'commit', '-qm', 'add factory']);

// 2. Committed project settings: RELATIVE marketplace path + enabledPlugins (what factory-init would write).
fs.mkdirSync(path.join(PROJ, '.claude'), { recursive: true });
fs.writeFileSync(path.join(PROJ, '.claude', 'settings.json'), JSON.stringify({
  extraKnownMarketplaces: { 'opencode-agents': { source: { source: 'directory', path: './.factory' } } },
  enabledPlugins: { 'opencode-agents@opencode-agents': true },
}, null, 2));

const ver = sh('claude', ['--version']); result('claude_version', ver.out.trim().split('\n').pop());
const val = sh('claude', ['plugin', 'validate', '.factory']); result('validate_rc', val.status);

// 3. Per-clone registration: local scope keeps committed settings relative.
const add = sh('claude', ['plugin', 'marketplace', 'add', './.factory', '--scope', 'local']);
result('mkt_add_local_ok', /Successfully added/.test(add.out));
const committed = fs.readFileSync(path.join(PROJ, '.claude', 'settings.json'), 'utf8');
result('committed_settings_still_relative', committed.includes('"./.factory"'));
const inst = sh('claude', ['plugin', 'install', 'opencode-agents@opencode-agents', '--scope', 'project']);
result('install_ok', /Successfully installed/.test(inst.out));
result('install_deps', (inst.out.match(/\+ \d+ dependenc[a-z]+: [a-z, ]+/) || ['none'])[0]);
const list = sh('claude', ['plugin', 'list']);
result('list_has_caveman_project', /caveman@opencode-agents[\s\S]{0,120}Scope: project/.test(list.out));
result('list_has_ponytail_project', /ponytail@opencode-agents[\s\S]{0,120}Scope: project/.test(list.out));
result('list_read_in_place', /Read from: .*\.factory/.test(list.out));
result('default_agents_dir_ignored', /Default agents\/ folder is ignored/.test(list.out));
try {
  const ip = JSON.parse(fs.readFileSync(path.join(HOME, '.claude', 'plugins', 'installed_plugins.json'), 'utf8'));
  result('pinned_shas', Object.fromEntries(Object.entries(ip.plugins).map(([k, v]) => [k, (v[0].gitCommitSha || '').slice(0, 12)])));
} catch (e) { result('pinned_shas', 'ERR ' + e.message); }

// 4. Session under -p with fake API: SessionStart hooks, additionalContext, agent body expansion, deps hooks.
async function session(tag, env) {
  const reqDir = path.join(T, `reqs-${tag}`); fs.mkdirSync(reqDir);
  const port = 18000 + Math.floor(Math.random() * 1000);
  const api = spawn(process.execPath, [path.join(here, 'fakeapi.mjs'), reqDir, String(port)], { stdio: 'ignore' });
  await new Promise((r) => setTimeout(r, 800));
  const out = path.join(T, `out-${tag}`);
  const e = { ...env, SPIKE_OUT: out, ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`, ANTHROPIC_API_KEY: 'sk-spike-dummy-not-a-secret' };
  const r = sh(env.__claude || 'claude', ['-p', '--agent', 'opencode-agents:probe', 'hi'], { env: e, timeout: 120000 });
  api.kill();
  const markers = fs.existsSync(out) ? fs.readdirSync(out) : [];
  const reqs = fs.readdirSync(reqDir).map((f) => fs.readFileSync(path.join(reqDir, f), 'utf8')).join('\n');
  result(`${tag}_hook_markers`, markers.map((m) => m.replace(/-\d+\.json$/, '')).sort());
  for (const m of markers) { const j = JSON.parse(fs.readFileSync(path.join(out, m), 'utf8')); result(`${tag}_${m.split('-').slice(0, 2).join('-')}_env`, { root: j.CLAUDE_PLUGIN_ROOT, SHELL: j.SHELL, MSYSTEM: j.MSYSTEM, PATH_HEAD: j.PATH_HEAD }); }
  result(`${tag}_api_requests`, fs.readdirSync(reqDir).length);
  result(`${tag}_ctx_exec_in_request`, reqs.includes('SPIKE-SS-CONTEXT ss-exec'));
  result(`${tag}_ctx_shell_in_request`, reqs.includes('SPIKE-SS-CONTEXT ss-shell'));
  const m = reqs.match(/Read `([^`]*canon\.md)`/);
  result(`${tag}_agent_body_path`, m ? m[1] : 'NOT FOUND');
  result(`${tag}_agent_listed_namespaced`, reqs.includes('opencode-agents:probe'));
  const home = fs.readdirSync(path.join(HOME, '.claude'));
  result(`${tag}_caveman_state`, home.filter((f) => f.includes('caveman')));
  result(`${tag}_ponytail_state`, home.filter((f) => f.includes('ponytail')));
  for (const f of home.filter((f) => /caveman|ponytail/.test(f))) fs.rmSync(path.join(HOME, '.claude', f), { recursive: true, force: true });
  return r;
}
await session('default', baseEnv);

if (win) {
  // Same session with Git (and its bash) removed from PATH: exec form must still run node.
  const p = (process.env.Path || process.env.PATH).split(';').filter((d) => !/\\Git\\/i.test(d));
  const where = spawnSync('where', ['claude'], { encoding: 'utf8', shell: true }).stdout.split(/\r?\n/).filter(Boolean);
  result('claude_where', where);
  const claudeAbs = where.find((w) => /\.exe$/i.test(w)) || where.find((w) => /\.cmd$/i.test(w)) || 'claude';
  const env = { ...baseEnv, Path: p.join(';'), PATH: p.join(';'), __claude: claudeAbs };
  delete env.CLAUDE_CODE_GIT_BASH_PATH;
  result('nogit_bash_on_path', spawnSync('where', ['bash'], { env, encoding: 'utf8', shell: true }).stdout.trim() || 'none');
  await session('nogitbash', env);
  // Claude finds Git Bash at its standard install path even off PATH; point it at a bogus bash instead.
  await session('badbashpath', { ...baseEnv, CLAUDE_CODE_GIT_BASH_PATH: 'C:\\nope\\bash.exe' });
}

// 5. Plugin MCP over npx on a cold npm cache (+ cmd /c variant on Windows).
if (win) {
  const mcpPath = path.join(PROJ, '.factory', '.mcp.json');
  const mcp = JSON.parse(fs.readFileSync(mcpPath, 'utf8'));
  mcp.mcpServers['codegraph-cmd'] = { command: 'cmd', args: ['/c', 'npx', '-y', '@colbymchenry/codegraph@1.6.7', 'serve', '--mcp'] };
  fs.writeFileSync(mcpPath, JSON.stringify(mcp));
}
// Same env + cwd as Claude's MCP spawn, but with stderr visible.
const diag = sh(process.execPath, [path.join(here, 'mcpprobe.mjs'), 'npx', '-y', '@colbymchenry/codegraph@1.6.7', 'serve', '--mcp'], { env: { ...baseEnv, MCP_SHELL: '1' }, noShell: true, timeout: 150000 });
result('mcp_diag', diag.out.replace(/\s+/g, ' ').slice(0, 400));
const ml = sh('claude', ['mcp', 'list'], { timeout: 240000 });
result('mcp_list_ms_cold', ml.ms);
for (const line of ml.out.split(/\r?\n/).filter((l) => /codegraph/.test(l))) result('mcp_line', line.replace(/\s+/g, ' ').slice(0, 200));
const ml2 = sh('claude', ['mcp', 'list'], { timeout: 240000 });
result('mcp_list_ms_warm', ml2.ms);

// 6. Guarded rtk PreToolUse command (shell form) with and without rtk on PATH, in the current shell's bash.
const J = JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', cwd: PROJ, tool_input: { command: 'git status' } });
const guard = 'command -v rtk >/dev/null 2>&1 && exec rtk hook claude || exit 0';
const bash = spawnSync('bash', ['-c', guard], { input: J, encoding: 'utf8', env: { ...baseEnv, PATH: (process.env.PATH || '').split(path.delimiter).filter((d) => !/rtk/i.test(d)).join(path.delimiter) } });
result('rtk_guard_missing', { rc: bash.status, stdout: (bash.stdout || '').trim(), err: bash.error?.code || '' });
console.log(`\nSPIKE TMP ${T}`);
