// Minimal MCP stdio server: writes a marker on spawn, answers initialize and tools/list.
import fs from 'node:fs'; import readline from 'node:readline';
fs.appendFileSync(process.argv[2], `spawned ${process.platform} ${new Date().toISOString()}\n`);
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', l => { let m; try { m = JSON.parse(l); } catch { return; } if (m.id === undefined) return;
  const result = m.method === 'initialize' ? { protocolVersion: m.params?.protocolVersion ?? '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'marker', version: '0' } } : m.method === 'tools/list' ? { tools: [] } : {};
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }) + '\n'); });
