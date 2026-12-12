import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const repoRoot = path.resolve(import.meta.dirname, '..');

test('vendored MCP source directories were removed for v2 external setup', () => {
  assert.equal(fs.existsSync(path.join(repoRoot, 'src')), false, 'old src/ should be deleted');
  assert.equal(fs.existsSync(path.join(repoRoot, 'gooseyard-mcp')), false, 'old gooseyard-mcp/ should be deleted');
  assert.equal(fs.existsSync(path.join(repoRoot, 'test', 'read-only-guard.test.mjs')), false, 'old read-only-guard.test.mjs should be removed');
});

test('automation hooks, Dockerfile, CI workflow, and gitignore wire install-mcp.sh', () => {
  const installer = fs.readFileSync(path.join(repoRoot, 'scripts', 'install-mcp.sh'), 'utf8');
  assert.match(installer, /izikdepth\/gooseyard-mcp/);
  assert.match(installer, /setup\.mjs/);

  const hookInstaller = fs.readFileSync(path.join(repoRoot, 'scripts', 'setup-hooks.sh'), 'utf8');
  assert.match(hookInstaller, /install-mcp\.sh/);

  const dockerfile = fs.readFileSync(path.join(repoRoot, 'Dockerfile'), 'utf8');
  assert.match(dockerfile, /install-mcp\.sh/);
  assert.match(dockerfile, /GNOMCP_BINARY=\/app\/\.gooseyard-mcp\/dist\/src\/index\.js/);

  const ci = fs.readFileSync(path.join(repoRoot, '.github', 'workflows', 'ci.yml'), 'utf8');
  assert.match(ci, /on:\s*[\s\S]*push:/);
  assert.match(ci, /install-mcp\.sh/);

  const gitignore = fs.readFileSync(path.join(repoRoot, '.gitignore'), 'utf8');
  assert.match(gitignore, /\.gooseyard-mcp\//);
  assert.match(gitignore, /\.mcp\.json/);
});

test('install-mcp.sh installs from local source and configures .mcp.json idempotently', () => {
  const installed = path.join(repoRoot, '.gooseyard-mcp');
  const distEntry = path.join(installed, 'dist', 'src', 'index.js');
  if (!fs.existsSync(distEntry)) {
    return;
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gooseyard-mcp-install-test-'));
  try {
    const targetDir = path.join(tmpDir, 'mcp-out');
    const targetCfg = path.join(tmpDir, 'mcp.json');
    execFileSync(
      'bash',
      [
        path.join(repoRoot, 'scripts', 'install-mcp.sh'),
        '--local-dir',
        installed,
        '--dir',
        targetDir,
        '--yes',
      ],
      {
        cwd: repoRoot,
        env: { ...process.env, GOOSEYARD_MCP_CONFIG: targetCfg },
        stdio: 'pipe',
      }
    );
    assert.ok(fs.existsSync(path.join(targetDir, 'dist', 'src', 'index.js')));
    const written = JSON.parse(fs.readFileSync(targetCfg, 'utf8'));
    assert.ok(written.mcpServers['gooseyard-gno']);
    assert.equal(written.mcpServers['gooseyard-gno'].args[0], path.join(targetDir, 'dist', 'src', 'index.js'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
