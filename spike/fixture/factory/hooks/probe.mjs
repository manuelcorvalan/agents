// Spike probe: records how a hook was invoked; SessionStart variants print additionalContext.
import fs from 'node:fs'; import path from 'node:path';
const dir = process.env.SPIKE_OUT || path.join(process.env.CLAUDE_PROJECT_DIR || process.cwd(), '.spike-out');
fs.mkdirSync(dir, { recursive: true });
let stdin = ''; try { stdin = fs.readFileSync(0, 'utf8'); } catch {}
const tag = process.argv[2] || 'x';
fs.writeFileSync(path.join(dir, `${tag}-${Date.now()}.json`), JSON.stringify({
  argv: process.argv, cwd: process.cwd(), CLAUDE_PLUGIN_ROOT: process.env.CLAUDE_PLUGIN_ROOT,
  CLAUDE_PROJECT_DIR: process.env.CLAUDE_PROJECT_DIR, SHELL: process.env.SHELL, MSYSTEM: process.env.MSYSTEM,
  PATH_HEAD: (process.env.PATH || process.env.Path || '').split(path.delimiter).slice(0, 3), stdin: stdin.slice(0, 300) }, null, 1));
if (tag.startsWith('ss')) console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'SPIKE-SS-CONTEXT ' + tag } }));
