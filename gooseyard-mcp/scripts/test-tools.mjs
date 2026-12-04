import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const rootDir = join(scriptDir, '..', '..');
const entrypoint = join(rootDir, 'dist', 'src', 'index.js');

const server = spawn('node', [entrypoint], {
  cwd: rootDir,
  env: process.env,
  stdio: ['pipe', 'pipe', 'inherit']
});

let buffer = '';
let requestId = 1;

function send(method, params = {}) {
  server.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: requestId++, method, params })}\n`);
}

server.stdout.setEncoding('utf8');
server.stdout.on('data', (chunk) => {
  buffer += chunk;
  const lines = buffer.split('\n');
  buffer = lines.pop() ?? '';
  for (const line of lines) {
    if (!line.trim()) continue;
    const message = JSON.parse(line);
    if (message.id === 1) send('tools/list', {});
    if (message.id === 2) {
      if (!Array.isArray(message.result?.tools) || message.result.tools.length === 0) {
        throw new Error('MCP tools/list returned no tools');
      }
      server.stdin.end();
      console.log(`MCP tools/list returned ${message.result.tools.length} tools`);
    }
  }
});

server.on('exit', (code) => {
  if (code !== null && code !== 0) process.exit(code);
});

send('initialize', {
  protocolVersion: '2025-06-18',
  capabilities: {},
  clientInfo: { name: 'gooseyard-test', version: '1.0.0' }
});
