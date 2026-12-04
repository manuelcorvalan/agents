// Spawns an MCP stdio server, sends initialize, prints ms until first response line.
import { spawn } from 'node:child_process';
const [cmd, ...args] = process.argv.slice(2); const t0 = Date.now();
const p = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'], shell: process.platform === 'win32' && process.env.MCP_SHELL === '1' });
p.on('error', e => { console.log('SPAWN_ERROR', e.code, e.message); process.exit(2); });
let buf = ''; p.stdout.on('data', d => { buf += d; if (buf.includes('"result"')) { console.log('MCP_INIT_OK_MS', Date.now() - t0, buf.slice(0, 160).replace(/\s+/g, ' ')); p.kill(); process.exit(0); } });
p.stderr.on('data', d => process.stderr.write(String(d).slice(0, 300)));
p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'spike', version: '0' } } }) + '\n');
setTimeout(() => { console.log('MCP_INIT_TIMEOUT_MS', Date.now() - t0); p.kill(); process.exit(1); }, 120000);
