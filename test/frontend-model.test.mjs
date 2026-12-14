import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { getBackendBaseUrl } from '../frontend/js/config/backend.js?v=20261209-v41';
import {
  packageDirectories,
  packageFiles,
  slugName,
  validatePath,
} from '../frontend/js/files/model.js';
import {
  beginGeneration,
  appendDraft,
  setGenerationState,
  parseDraftFiles,
  hasDraft,
  assertSavedCode,
  isGenerationActive,
  reconcileStaleGeneration,
  clearActiveGeneration,
  getContinuationPayload,
  buildContinuationPrompt,
  discardDraft,
} from '../frontend/js/generation-stream.js?v=20261209-v42';
import { renderBrandLogo, MAX_ACTIVE_WORKSPACE_TABS } from '../frontend/js/tab-guard.js';
import {
  PROVIDER_PRESETS,
  isKeyOptionalProvider,
  list as listProviders,
  listConfigured as listConfiguredProviders,
  getConfigurationStatus as getProviderConfigStatus,
  saveProvider,
  getActive as getActiveProvider,
  setKey as setProviderKey,
  getKey as getProviderKey,
  deleteProvider,
} from '../frontend/js/providers.js?v=20261209-v40';

const projectWith = (paths) => ({
  id: 'test',
  name: 'test',
  tree: { files: paths.map((path) => ({ path, content: 'package x' })) },
});

test('empty state exposes one canonical Generate action', () => {
  const createSource = fs.readFileSync(new URL('../frontend/js/views/create.js', import.meta.url), 'utf8');
  const explorerSource = fs.readFileSync(new URL('../frontend/js/files/explorer.js', import.meta.url), 'utf8');
  assert.equal(createSource.includes('id="empty-project-generate"'), false);
  assert.equal(explorerSource.includes('explorer-empty-ai'), false);
});

test('packageFiles returns the direct files of a nested package', () => {
  const project = projectWith([
    'vault/vault.gno',
    'vault/vault_test.gno',
    'vault/gnomod.toml',
    'vault/README.md',
  ]);
  assert.deepEqual(packageDirectories(project), ['vault']);
  assert.deepEqual(
    packageFiles(project, 'vault').map((file) => file.path),
    ['vault/vault.gno', 'vault/vault_test.gno', 'vault/gnomod.toml', 'vault/README.md'],
  );
});

test('packageFiles returns root files for the root package', () => {
  const project = projectWith(['realm.gno', 'realm_test.gno']);
  assert.deepEqual(packageDirectories(project), ['']);
  assert.deepEqual(
    packageFiles(project, '').map((file) => file.path),
    ['realm.gno', 'realm_test.gno'],
  );
});

test('packageFiles excludes files in nested subdirectories', () => {
  const project = projectWith(['vault/vault.gno', 'vault/filetests/gotcha_filetest.gno']);
  assert.deepEqual(
    packageFiles(project, 'vault').map((file) => file.path),
    ['vault/vault.gno'],
  );
});

test('packageDirectories falls back to the root for non-package files', () => {
  const project = projectWith(['vault/README.md', 'other.txt']);
  assert.deepEqual(packageDirectories(project), ['']);
});

test('slugName produces valid package name components', () => {
  assert.equal(slugName('Cosmic Vault'), 'cosmic_vault');
  assert.equal(slugName('  My_Realm! '), 'my_realm');
  assert.equal(slugName('!!!'), 'gooseyard_contract');
  assert.equal(slugName(''), 'gooseyard_contract');
});

test('stream drafts split JSON and delimited files incrementally', () => {
  const project = { id:'stream', name:'Stream', tree:{files:[{path:'vault/vault.gno',content:'package vault',modified:false}],folders:[],expandedFolders:['']},openTabs:[],history:[] };
  beginGeneration(project,'request-1');
  appendDraft(project,{text:'{"summary":"x","operations":[{"op":"update","path":"vault/vault.g',requestId:'request-1'});
  appendDraft(project,{text:'no","content":"package va',requestId:'request-1'});
  appendDraft(project,{text:'ult\\nfunc Hello() {}"}]}',requestId:'request-1'});
  assert.equal(project.generationDraft.status,'generating');
  assert.equal(project.generationDraft.files['vault/vault.gno'],'package vault\nfunc Hello() {}');
  setGenerationState(project,'cancelled',{code:'cancelled',message:'Stopped'});
  assert.equal(project.generationDraft.status,'cancelled');
  assert.equal(hasDraft(project),true);
  assert.throws(() => assertSavedCode(project,'Testing'),/unavailable/);

  const delimited = '=== FILE: vault/vault.gno | reason: test ===\n```gno\npackage vault\n```\n=== END FILE ===';
  assert.deepEqual(parseDraftFiles(delimited), {'vault/vault.gno':'package vault'});
});

test('unsafe draft paths are ignored and old request chunks are prevented', () => {
  const project = { id:'stream', name:'Stream', tree:{files:[],folders:[],expandedFolders:['']},openTabs:[],history:[] };
  beginGeneration(project,'new-request');
  appendDraft(project,{text:'=== FILE: ../secret.gno | reason: test ===\npackage evil\n=== END FILE ===',requestId:'old-request'});
  assert.deepEqual(project.generationDraft.files,{});
  appendDraft(project,{text:'=== FILE: ../secret.gno | reason: test ===\npackage evil\n=== END FILE ===',requestId:'new-request'});
  assert.deepEqual(project.generationDraft.files,{});
});

test('validatePath rejects traversal and invalid names', () => {
  assert.equal(validatePath('vault/vault.gno'), null);
  assert.ok(validatePath('/abs/path'));
  assert.ok(validatePath('a/../b'));
  assert.ok(validatePath('a\\b'));
  assert.ok(validatePath(''));
});

test('in-progress streaming JSON and delimited drafts extract live code before closing delimiters', () => {
  const partialJson = '{"summary":"ok","operations":[{"op":"create","path":"vault/vault.gno","content":"package vault\\nfunc Live() int {\\n\\treturn 42';
  const parsedJson = parseDraftFiles(partialJson);
  assert.equal(parsedJson['vault/vault.gno'], 'package vault\nfunc Live() int {\n\treturn 42');

  const partialDelimited = '=== FILE: vault/vault.gno | reason: live ===\npackage vault\nfunc One() {}';
  const parsedDelim = parseDraftFiles(partialDelimited);
  assert.equal(parsedDelim['vault/vault.gno'], 'package vault\nfunc One() {}');
});

test('stale or injected requestIds cannot stop an active generation draft', () => {
  const project = { id: 'stream', name: 'Stream', tree: { files: [], folders: [], expandedFolders: [''] }, openTabs: [], history: [] };
  beginGeneration(project, 'active-1');
  setGenerationState(project, 'failed', { code: 'cancelled', message: 'Injected cancel' }, 'stale-0');
  assert.equal(project.generationDraft.status, 'generating');
  setGenerationState(project, 'cancelled', { code: 'cancelled', message: 'Injected stop' }, 'injected-2');
  assert.equal(project.generationDraft.status, 'generating');
});

test('brand logo helper emits responsive WebP/PNG picture and tab guard constant is bounded', () => {
  const html = renderBrandLogo({ priority: true });
  assert.match(html, /gooseyard-logo-128\.webp/);
  assert.match(html, /gooseyard-logo-128\.png/);
  assert.match(html, /fetchpriority="high"/);
  assert.match(html, /width="24" height="24"/);
  assert.ok(MAX_ACTIVE_WORKSPACE_TABS >= 2 && MAX_ACTIVE_WORKSPACE_TABS <= 12);
});

test('provider presets include Ollama, Gemini, Groq, OpenRouter, DeepSeek with optional local key', () => {
  for (const kind of ['ollama', 'gemini', 'groq', 'openrouter', 'deepseek', 'quavence', 'openai', 'claude']) {
    assert.ok(PROVIDER_PRESETS[kind], `missing preset ${kind}`);
  }
  assert.equal(isKeyOptionalProvider('ollama'), true);
  assert.equal(isKeyOptionalProvider('gemini'), false);
  assert.equal(isKeyOptionalProvider('claude'), false);
});

test('providers can be added, persisted, keyed, and recovered even if stored value is malformed', async () => {
  const memLocal = new Map();
  const memSession = new Map();
  const makeStore = (map) => ({
    get length() { return map.size; },
    key(i) { return [...map.keys()][i] ?? null; },
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(k, String(v)); },
    removeItem(k) { map.delete(k); },
  });
  const prevWindow = globalThis.window;
  const prevLocal = globalThis.localStorage;
  const prevSession = globalThis.sessionStorage;
  globalThis.localStorage = makeStore(memLocal);
  globalThis.sessionStorage = makeStore(memSession);
  globalThis.window = {
    localStorage: globalThis.localStorage,
    sessionStorage: globalThis.sessionStorage,
    addEventListener() {},
    dispatchEvent() {},
  };
  try {
    // Simulate corrupted non-array providers.list value in localStorage.
    globalThis.localStorage.setItem('gooseyard:v1:providers.list', JSON.stringify({ broken: true }));
    assert.deepEqual(await listProviders(), []);

    const ollama = await saveProvider({ kind: 'ollama' });
    assert.equal(ollama.label, PROVIDER_PRESETS.ollama.label);
    assert.equal(ollama.baseUrl, PROVIDER_PRESETS.ollama.baseUrl);
    assert.equal(ollama.modelId, PROVIDER_PRESETS.ollama.model);

    const gemini = await saveProvider({ label: 'My Gemini', kind: 'gemini' });
    await setProviderKey(gemini.id, 'AIzaTestKey1234', 'session');
    assert.equal(await getProviderKey(gemini.id), 'AIzaTestKey1234');
    assert.equal((await listProviders()).length, 2);
    assert.equal((await getActiveProvider())?.id, ollama.id);

    await deleteProvider(ollama.id);
    assert.equal((await getActiveProvider())?.id, gemini.id);

    // Cloud provider without key must be excluded from listConfigured while local key-optional stays ready.
    const openaiNoKey = await saveProvider({ label: 'Unkeyed ChatGPT', kind: 'openai' });
    const configured = await listConfiguredProviders();
    assert.deepEqual(configured.map((p) => p.id), [gemini.id]);
    const cfgStatus = await getProviderConfigStatus();
    assert.equal(cfgStatus.totalSaved, 2);
    assert.equal(cfgStatus.readyProviders.length, 1);

    await setProviderKey(gemini.id, '', 'session');
    const missingStatus = await getProviderConfigStatus();
    assert.equal(missingStatus.totalSaved, 2);
    assert.equal(missingStatus.readyProviders.length, 0);
    await deleteProvider(openaiNoKey.id);
  } finally {
    globalThis.window = prevWindow;
    globalThis.localStorage = prevLocal;
    globalThis.sessionStorage = prevSession;
  }
});

test('settings provider editor uses native dialog, prefilled labels, and accessible validation', () => {
  const settingsSource = fs.readFileSync(new URL('../frontend/js/views/settings.js', import.meta.url), 'utf8');
  assert.match(settingsSource, /document\.createElement\('dialog'\)/);
  assert.match(settingsSource, /id="provider-editor-form"/);
  assert.match(settingsSource, /id="provider-label-error"/);
  assert.match(settingsSource, /addProviderBtn\?\.addEventListener\('click'/);
  assert.ok(
    settingsSource.indexOf("addProviderBtn?.addEventListener('click'") <
      settingsSource.indexOf('await renderProviderList()'),
    '#add-provider click handler should attach before awaiting renderProviderList()',
  );
});

test('generation only blocks while an in-flight AI request is running and clears stale generating drafts', () => {
  const staleEmpty = {
    id: 'stale-empty',
    name: 'StaleEmpty',
    tree: { files: [], folders: [], expandedFolders: [''] },
    openTabs: [],
    history: [],
    generationDraft: { requestId: 'dead-1', status: 'generating', raw: '', files: {}, error: null },
  };
  assert.equal(isGenerationActive(staleEmpty), false);
  assert.equal(reconcileStaleGeneration(staleEmpty), true);
  assert.equal(staleEmpty.generationDraft, null);
  assert.equal(hasDraft(staleEmpty), false);
  assert.doesNotThrow(() => assertSavedCode(staleEmpty, 'Testing'));

  const stalePartial = {
    id: 'stale-partial',
    name: 'StalePartial',
    tree: { files: [], folders: [], expandedFolders: [''] },
    openTabs: [],
    history: [],
    generationDraft: {
      requestId: 'dead-2',
      status: 'generating',
      raw: 'package demo',
      files: { 'realm.gno': 'package demo' },
      error: null,
    },
  };
  assert.equal(isGenerationActive(stalePartial), false);
  assert.equal(reconcileStaleGeneration(stalePartial), true);
  assert.equal(stalePartial.generationDraft.status, 'failed');

  const liveProject = {
    id: 'live-proj',
    name: 'Live',
    tree: { files: [], folders: [], expandedFolders: [''] },
    openTabs: [],
    history: [],
  };
  beginGeneration(liveProject, 'req-live');
  assert.equal(isGenerationActive(liveProject), true);
  assert.equal(reconcileStaleGeneration(liveProject), false);
  clearActiveGeneration(liveProject, 'req-live');
  assert.equal(isGenerationActive(liveProject), false);
});

import {
  ensureTree,
  upsertFile,
  deletePath,
  renamePath,
  addFolder,
  folderExists,
  isTestFile,
  contractFiles,
  testSuiteFiles,
  primaryContractFile,
  resolveDeployPackagePath,
} from '../frontend/js/files/model.js?v=20261205-v12';
import { buildTree } from '../frontend/js/files/tree.js?v=20261205-v12';
import { saveDraftAtomically, recoverInterruptedDrafts } from '../frontend/js/generation-stream.js?v=20261209-v42';

const newProject = () => ensureTree({ id: 'files', name: 'Files', tree: { files: [], folders: [], expandedFolders: [''], openTabs: [] } });

test('deletePath removes folders recursively with tabs, folder records and expanded state', () => {
  const project = newProject();
  upsertFile(project, 'vault/a.gno', 'a');
  upsertFile(project, 'vault/sub/b.gno', 'b');
  upsertFile(project, 'keep.gno', 'k');
  project.tree.folders.push('vault/empty');
  project.tree.expandedFolders.push('vault', 'vault/sub');
  project.tree.openTabs.push({ path: 'vault/a.gno' }, { path: 'keep.gno' });
  deletePath(project, 'vault');
  assert.deepEqual(project.tree.files.map((f) => f.path), ['keep.gno']);
  assert.deepEqual(project.tree.folders, []);
  assert.deepEqual(project.tree.expandedFolders, ['']);
  assert.deepEqual(project.tree.openTabs.map((t) => t.path), ['keep.gno']);
});

test('renamePath moves files, folders and tabs, and refuses collisions', () => {
  const project = newProject();
  upsertFile(project, 'vault/a.gno', 'a');
  upsertFile(project, 'other.gno', 'o');
  project.tree.folders.push('vault/empty');
  project.tree.openTabs.push({ path: 'vault/a.gno' });
  renamePath(project, 'vault', 'token');
  assert.deepEqual(project.tree.files.map((f) => f.path).sort(), ['other.gno', 'token/a.gno']);
  assert.deepEqual(project.tree.folders, ['token/empty']);
  assert.deepEqual(project.tree.openTabs.map((t) => t.path), ['token/a.gno']);
  assert.throws(() => renamePath(project, 'other.gno', 'TOKEN/A.gno'), /already exists/);
  assert.throws(() => renamePath(project, 'missing.gno', 'x.gno'), /does not exist/);
  assert.throws(() => renamePath(project, 'token', 'token/inner'), /into itself/);
});

test('empty folders persist and duplicates are rejected', () => {
  const project = newProject();
  addFolder(project, 'docs');
  assert.equal(folderExists(project, 'docs'), true);
  assert.throws(() => addFolder(project, 'DOCS'), /already exists/);
  upsertFile(project, 'file.gno', '');
  assert.throws(() => addFolder(project, 'file.gno'), /already exists/);
});

test('saveDraftAtomically saves a "saving" draft, keeps concurrent user files, and drops the raw stream', async () => {
  const prevWindow = globalThis.window;
  const prevLocal = globalThis.localStorage;
  const mem = new Map();
  globalThis.localStorage = { get length() { return mem.size; }, key: (i) => [...mem.keys()][i] ?? null, getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
  globalThis.window = { localStorage: globalThis.localStorage, addEventListener() {}, dispatchEvent() {} };
  try {
    const project = newProject();
    upsertFile(project, 'old.gno', 'package old');
    beginGeneration(project, 'req-save');
    // User creates a file while the AI is streaming.
    upsertFile(project, 'mine.gno', 'package mine');
    appendDraft(project, { text: '=== FILE: cosmic_vault/token.gno | reason: t ===\npackage token\n=== END FILE ===', requestId: 'req-save' });
    setGenerationState(project, 'completed', null, 'req-save');
    setGenerationState(project, 'saving', null, 'req-save');
    await saveDraftAtomically(project, [
      { op: 'create', path: 'cosmic_vault/token.gno', content: 'package token', reason: 't' },
      { op: 'delete', path: 'old.gno' },
    ], 'req-save');
    const paths = project.tree.files.map((f) => f.path).sort();
    assert.deepEqual(paths, ['cosmic_vault/token.gno', 'mine.gno']);
    assert.equal(project.generationDraft.status, 'saved');
    assert.equal(project.generationDraft.raw, '');
    assert.equal(hasDraft(project), false);
  } finally {
    globalThis.window = prevWindow;
    globalThis.localStorage = prevLocal;
  }
});

test('interrupted completed/saving drafts are recovered so they cannot block forever', () => {
  const project = { id: 'p', generationDraft: { requestId: 'x', status: 'saving', raw: '', files: {}, error: null } };
  assert.equal(recoverInterruptedDrafts(project), true);
  assert.equal(project.generationDraft.status, 'failed');
});

test('contracts and tests stay separated across build/deploy vs test suite and empty folders appear in buildTree', () => {
  const project = newProject();
  addFolder(project, 'contracts_docs');
  upsertFile(project, 'tests/vault_test.gno', 'package vault\nimport "testing"\nfunc TestVault(t *testing.T) {}');
  upsertFile(project, 'vault/vault.gno', 'package vault\nfunc Deposit() {}');
  upsertFile(project, 'vault/gnomod.toml', 'module = "gno.land/r/demo/vault"\ngno = "0.9"\n');

  assert.equal(isTestFile('tests/vault_test.gno'), true);
  assert.equal(isTestFile('vault/vault.gno'), false);
  assert.deepEqual(packageDirectories(project), ['vault']);
  assert.equal(primaryContractFile(project)?.path, 'vault/vault.gno');
  assert.deepEqual(contractFiles(project, 'vault').map((f) => f.path), ['vault/vault.gno', 'vault/gnomod.toml']);
  assert.deepEqual(testSuiteFiles(project, 'vault').map((f) => f.name).sort(), ['gnomod.toml', 'vault.gno', 'vault_test.gno']);

  const root = buildTree(project);
  assert.equal(root.folders.has('contracts_docs'), true);
  assert.equal(root.folders.has('tests'), true);
  assert.equal(root.folders.has('vault'), true);
});

test('resolveDeployPackagePath rewrites demo/gooseyard namespaces to connected wallet address', () => {
  const addr = 'g16h3lz000000000000000000000000000000jrv0r';
  assert.equal(
    resolveDeployPackagePath('gno.land/r/demo/cosmic_vault', addr, 'Cosmic Vault'),
    `gno.land/r/${addr}/cosmic_vault`,
  );
  assert.equal(
    resolveDeployPackagePath('gno.land/r/gooseyard/cosmic_vault', addr, 'Cosmic Vault'),
    `gno.land/r/${addr}/cosmic_vault`,
  );
  assert.equal(
    resolveDeployPackagePath('', addr, 'Cosmic Vault'),
    `gno.land/r/${addr}/cosmic_vault`,
  );
  assert.equal(
    resolveDeployPackagePath('gno.land/r/myhandle/cosmic_vault', addr, 'Cosmic Vault'),
    'gno.land/r/myhandle/cosmic_vault',
  );
});

test('getBackendBaseUrl resolves same-origin on Railway, localhost:8080 on static dev ports, and meta/query overrides', () => {
  const prevWindow = globalThis.window;
  const prevLocal = globalThis.localStorage;
  const prevDoc = globalThis.document;
  try {
    globalThis.localStorage = { getItem: () => null };
    globalThis.document = { querySelector: () => null };

    globalThis.window = {
      location: { protocol: 'https:', hostname: 'gooseyard.up.railway.app', port: '', search: '' },
    };
    assert.equal(getBackendBaseUrl(), '');

    globalThis.window = {
      location: { protocol: 'http:', hostname: 'localhost', port: '4173', search: '' },
    };
    assert.equal(getBackendBaseUrl(), 'http://localhost:8080');

    globalThis.window = {
      location: {
        protocol: 'https:',
        hostname: 'frontend.up.railway.app',
        port: '',
        search: '?backend=https://api.up.railway.app/',
      },
    };
    assert.equal(getBackendBaseUrl(), 'https://api.up.railway.app');

    globalThis.window = {
      location: {
        protocol: 'https:',
        hostname: 'frontend.up.railway.app',
        port: '',
        search: '?backend=http://insecure.example',
      },
    };
    assert.equal(getBackendBaseUrl(), '');

    globalThis.document = {
      querySelector: (selector) =>
        selector === 'meta[name="gooseyard-backend"]'
          ? { getAttribute: () => 'https://meta-api.up.railway.app/' }
          : null,
    };
    globalThis.window = {
      location: { protocol: 'https:', hostname: 'frontend.up.railway.app', port: '', search: '' },
    };
    assert.equal(getBackendBaseUrl(), 'https://meta-api.up.railway.app');
  } finally {
    globalThis.window = prevWindow;
    globalThis.localStorage = prevLocal;
    globalThis.document = prevDoc;
  }
});

test('landing page copy reflects browser cache key storage and quoted audit wording', () => {
  const landingSource = fs.readFileSync(new URL('../frontend/js/views/landing.js', import.meta.url), 'utf8');
  assert.ok(landingSource.includes('Create, test, "audit", and deploy Gno smart contracts in one focused workspace. Gno is the smart contract language of gno.land.'));
  assert.ok(landingSource.includes('Non-custodial: your keys stay in your browser cache. Testnet by default.'));
  assert.ok(landingSource.includes('Your keys stay in your browser cache. Mainnet switching requires explicit confirmation each time and uses real funds. AI tests and "audits" assist review, but do not replace a professional audit.'));
});

test('requestContractFix uses providers module namespace instead of undefined destructuring', () => {
  const apiSource = fs.readFileSync(new URL('../frontend/js/api.js', import.meta.url), 'utf8');
  assert.equal(apiSource.includes('const [{ providers }'), false);
  assert.ok(apiSource.includes('await providersModule.getActive()'));
});

test('workspace console output panel is vertically scrollable with custom scrollbar styling', () => {
  const cssSource = fs.readFileSync(new URL('../frontend/css/workspace.css', import.meta.url), 'utf8');
  const consoleSource = fs.readFileSync(new URL('../frontend/js/files/console.js', import.meta.url), 'utf8');
  assert.match(cssSource, /#console-content\{[^}]*overflow-y:auto/);
  assert.match(cssSource, /#console-content\{[^}]*scrollbar-color:/);
  assert.ok(cssSource.includes('@supports not (scrollbar-color:auto){#console-content{scrollbar-width:auto}#console-content::-webkit-scrollbar'));
  assert.match(consoleSource, /id="console-content"[^>]*tabindex="0"/);
  assert.match(consoleSource, /host\.scrollTop = host\.scrollHeight/);
  assert.match(consoleSource, /writeToClipboard/);
  assert.match(consoleSource, /execCommand\("copy"\)/);
  assert.match(consoleSource, /copyButton\.textContent = ok \? "Copied" : "Failed"/);
});

test('workspace settings open in a top-layer side panel while keeping dedicated #/settings route', () => {
  const settingsSource = fs.readFileSync(new URL('../frontend/js/views/settings.js', import.meta.url), 'utf8');
  const workspaceSource = fs.readFileSync(new URL('../frontend/js/views/workspace.js', import.meta.url), 'utf8');
  const createSource = fs.readFileSync(new URL('../frontend/js/views/create.js', import.meta.url), 'utf8');
  const promptSource = fs.readFileSync(new URL('../frontend/js/prompt-modal.js', import.meta.url), 'utf8');
  const walletHeaderSource = fs.readFileSync(new URL('../frontend/js/ui/wallet-header.js', import.meta.url), 'utf8');
  const layoutCss = fs.readFileSync(new URL('../frontend/css/layout.css', import.meta.url), 'utf8');

  assert.match(settingsSource, /export async function openSettingsDrawer/);
  assert.match(settingsSource, /export async function renderSettings/);
  assert.match(settingsSource, /drawer\.className = 'settings-drawer'/);
  assert.match(settingsSource, /drawer\.setAttribute\('closedby', 'any'\)/);
  assert.match(settingsSource, /id="settings-open-full-page"[^>]*href="#\/settings"/);
  assert.match(settingsSource, /id="settings-data-details"/);

  assert.match(workspaceSource, /id="workspace-settings"/);
  assert.match(workspaceSource, /openSettingsDrawer\(/);
  assert.equal(workspaceSource.includes('<a class="sidebar-link" href="#/settings"'), false);
  assert.equal(createSource.includes('location.hash = "#/settings"'), false);
  assert.equal(createSource.includes('openSettingsDrawer('), false);
  assert.equal(promptSource.includes('href="#/settings"'), false);
  assert.match(promptSource, /openSettingsDrawer\(\{ section: "providers" \}\)/);

  // Confirmations use native modal <dialog> so they render in the top layer above the drawer.
  assert.match(walletHeaderSource, /document\.createElement\('dialog'\)/);
  assert.match(walletHeaderSource, /modal\.showModal\(\)/);

  // Top-layer drawer animations & containment.
  assert.match(layoutCss, /dialog\.settings-drawer\[open\]:where\(:not\(\[data-closing\]\)\)/);
  assert.match(layoutCss, /transition-behavior:\s*allow-discrete/);
  assert.match(layoutCss, /dialog\.settings-drawer:modal\s*\{[^}]*overscroll-behavior:\s*contain/);
});

test('landing How it works section showcases Goose Indexer and Goose MCP with repo links', () => {
  const landingSource = fs.readFileSync(new URL('../frontend/js/views/landing.js', import.meta.url), 'utf8');
  const styleCss = fs.readFileSync(new URL('../frontend/style.css', import.meta.url), 'utf8');

  assert.ok(landingSource.includes('Goose Indexer'));
  assert.ok(landingSource.includes('Goose MCP'));
  assert.ok(landingSource.includes('https://github.com/izikdepth/gooseyard-indexer'));
  assert.ok(landingSource.includes('https://github.com/izikdepth/gooseyard-mcp'));
  assert.match(styleCss, /\.workflow-pipeline\s*\{/);
});

test('file, folder, and project names use IME-safe inline editing instead of window.prompt', () => {
  const inlineSource = fs.readFileSync(new URL('../frontend/js/ui/inline-edit.js', import.meta.url), 'utf8');
  const explorerSource = fs.readFileSync(new URL('../frontend/js/files/explorer.js', import.meta.url), 'utf8');
  const workspaceSource = fs.readFileSync(new URL('../frontend/js/views/workspace.js', import.meta.url), 'utf8');

  assert.match(inlineSource, /export function startInlineEdit/);
  assert.match(inlineSource, /event\.isComposing\s*\|\|\s*event\.keyCode\s*===\s*229/);
  assert.equal(explorerSource.includes('window.prompt'), false);
  assert.match(explorerSource, /startInlineEdit\(/);
  assert.match(explorerSource, /tree\.addEventListener\("dblclick"/);
  assert.equal(workspaceSource.includes('window.prompt'), false);
  assert.match(workspaceSource, /startInlineEdit\(/);
  assert.match(workspaceSource, /className = "project-more"/);
  assert.equal(workspaceSource.includes('id="project-menu"'), false);
  assert.equal(workspaceSource.includes('id="project-actions-menu"'), false);
  assert.match(workspaceSource, /id = "sidebar-project-menu"[\s\S]*Undo last AI change[\s\S]*Rename project[\s\S]*Delete project/);
});

test('deploy view omits duplicate wallet button, mainnet warning, bottom gate, header Deploy button, and decodes RPC balance safely', async () => {
  const deploySource = fs.readFileSync(new URL('../frontend/js/views/deploy.js', import.meta.url), 'utf8');
  const workspaceSource = fs.readFileSync(new URL('../frontend/js/views/workspace.js', import.meta.url), 'utf8');
  const walletSource = fs.readFileSync(new URL('../frontend/js/wallet.js', import.meta.url), 'utf8');
  const walletHeaderSource = fs.readFileSync(new URL('../frontend/js/ui/wallet-header.js', import.meta.url), 'utf8');
  const appSource = fs.readFileSync(new URL('../frontend/app.js', import.meta.url), 'utf8');
  const workspaceCss = fs.readFileSync(new URL('../frontend/css/workspace.css', import.meta.url), 'utf8');

  assert.equal(walletHeaderSource.includes('id = \'mainnet-banner\''), false);
  assert.equal(workspaceCss.includes('.mainnet-banner'), false);
  const toastSource = fs.readFileSync(new URL('../frontend/js/ui/toast.js', import.meta.url), 'utf8');
  assert.match(walletHeaderSource, /gooseyard:mainnet-warning/);
  assert.match(appSource, /id:\s*'mainnet-warning-popup'/);
  assert.match(appSource, /durationMs:\s*5000/);
  assert.match(toastSource, /toast-dismiss/);

  assert.equal(deploySource.includes('id="deploy-connect-wallet"'), false);
  assert.equal(deploySource.includes('id="deploy-wallet-gate"'), false);
  assert.equal(deploySource.includes('Real funds · explicit confirmation'), false);
  assert.equal(deploySource.includes('Review mainnet deployment'), false);
  assert.equal(deploySource.includes('id="mainnet-confirm"'), false);
  assert.equal(deploySource.includes('id="gas-wanted"'), false);
  assert.equal(deploySource.includes('id="gas-fee"'), false);
  assert.equal(deploySource.includes('deploy-warning'), false);
  assert.equal(deploySource.includes('class="network-options"'), false);
  assert.match(deploySource, /<label for="deploy-network">Switch chain<\/label>/);
  assert.match(deploySource, /<select id="deploy-network" class="chain-select" name="network">/);
  assert.match(workspaceCss, /appearance:\s*base-select/);
  assert.match(walletHeaderSource, /id="wallet-chain-menu" class="wallet-chain-menu" popover="auto"/);
  assert.match(walletHeaderSource, /data-network="testnet"[\s\S]*Onyx testnet/);
  assert.match(walletHeaderSource, /data-network="mainnet"[\s\S]*Gno mainnet/);
  assert.match(workspaceSource, /if \(stage === "deploy"\)\s*\{\s*primaryHost\.innerHTML = "";/);
  assert.match(deploySource, /id="package-path-info-btn"/);
  assert.match(deploySource, /id="package-path-hint"[^>]*hidden/);
  assert.match(deploySource, /ensureWalletReadyForDeploy/);
  assert.match(deploySource, /id="deploy-memo"[^>]*value="gooseyard"/);
  assert.match(deploySource, /value\.trim\(\) \|\| "gooseyard"/);
  assert.match(deploySource, /showInstallAdenaPrompt/);
  assert.match(deploySource, /await wallet\.connect\(\)/);
  assert.match(deploySource, /deployButton\.disabled = deployingInFlight/);
  assert.match(workspaceCss, /\.deploy-button\s*\{\s*width:auto/);
  assert.match(workspaceCss, /\.deploy-result\s*\{\s*flex:0 0 auto/);
  assert.match(workspaceCss, /\.deploy-result\.error-state\s*\{[^}]*border-radius:10px/);

  // Wallet caches connected address and chain across refreshes.
  assert.match(walletSource, /STORAGE_CACHED_ADDRESS/);
  assert.match(walletSource, /STORAGE_CACHED_CHAIN/);

  // formatGnoBalance decodes base64 abci_query Data and never returns [object Object].
  const prevWindow = globalThis.window;
  const prevLocal = globalThis.localStorage;
  const mem = new Map();
  globalThis.localStorage = { get length() { return mem.size; }, key: (i) => [...mem.keys()][i] ?? null, getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
  globalThis.window = { localStorage: globalThis.localStorage, addEventListener() {}, dispatchEvent() {} };
  try {
    const { formatGnoBalance } = await import('../frontend/js/views/deploy.js?v=20261209-v43');
    const encoded = Buffer.from('"1250000ugnot"', 'utf8').toString('base64');
    assert.equal(formatGnoBalance({ balance: { response: { ResponseBase: { Data: encoded } } } }), '1.25 GNOT');
    assert.equal(formatGnoBalance({ balance: { response: { ResponseBase: { Data: null, Error: null } } } }), '0 GNOT');
    assert.equal(formatGnoBalance({ balance: { unexpected: true } }), '');
  } finally {
    globalThis.window = prevWindow;
    globalThis.localStorage = prevLocal;
  }
});

test('all workspace panels, dividers, and boxes expose adjustable resize handles via shared resizable helper', async () => {
  const { clampSize } = await import('../frontend/js/ui/resizable.js');
  assert.equal(clampSize(10, 100, 300), 100);
  assert.equal(clampSize(500, 100, 300), 300);
  assert.equal(clampSize(220, 100, 300), 220);

  const resizableSource = fs.readFileSync(new URL('../frontend/js/ui/resizable.js', import.meta.url), 'utf8');
  const workspaceSource = fs.readFileSync(new URL('../frontend/js/views/workspace.js', import.meta.url), 'utf8');
  const createSource = fs.readFileSync(new URL('../frontend/js/views/create.js', import.meta.url), 'utf8');
  const testSource = fs.readFileSync(new URL('../frontend/js/views/test.js', import.meta.url), 'utf8');
  const auditSource = fs.readFileSync(new URL('../frontend/js/views/audit.js', import.meta.url), 'utf8');
  const deploySource = fs.readFileSync(new URL('../frontend/js/views/deploy.js', import.meta.url), 'utf8');
  const workspaceCss = fs.readFileSync(new URL('../frontend/css/workspace.css', import.meta.url), 'utf8');

  assert.match(resizableSource, /export function bindResizableHandles/);
  assert.match(workspaceSource, /data-resize="sidebar-width"/);
  assert.match(workspaceSource, /id="results-dock-resize-width"/);
  assert.match(createSource, /data-resize="rail-width"/);
  assert.equal(createSource.includes('data-view="settings"'), false);
  assert.match(createSource, /data-resize="explorer-width"/);
  assert.match(createSource, /consoleResize\.dataset\.resize = "console-height"/);
  assert.match(auditSource, /data-resize="findings-width"/);
  assert.match(auditSource, /data-resize="provider-height"/);
  for (const id of ['status-width', 'card-width', 'card-height', 'grid-split', 'preflight-height']) {
    assert.ok(deploySource.includes(`data-resize="${id}"`), `Missing deploy handle ${id}`);
  }
  for (const id of [
    'summary-col-1',
    'summary-col-2',
    'summary-width',
    'summary-height',
    'results-top',
    'results-height',
    'results-left',
    'results-width',
    'log-width',
  ]) {
    assert.ok(testSource.includes(`data-resize="${id}"`), `Missing test handle ${id}`);
  }
  for (const src of [workspaceSource, createSource, testSource, auditSource, deploySource]) {
    assert.match(src, /bindResizableHandles/);
  }
  assert.match(workspaceCss, /--workspace-sidebar-width/);
  assert.match(workspaceCss, /--code-explorer-width/);
  assert.match(workspaceCss, /--code-console-height/);
  assert.match(workspaceCss, /--audit-findings-width/);
  assert.match(workspaceCss, /--deploy-status-width/);
  assert.match(workspaceCss, /\.pane-resize-handle\.vertical/);
  assert.match(workspaceCss, /\.pane-resize-handle\.horizontal/);
  assert.match(workspaceCss, /\.test-results-wrap/);
});

test('editor tabs pack left-to-right and clicking an already-opened file switches active view', async () => {
  const { ProjectEditor, projectTreeActive } = await import('../frontend/js/files/editor.js?v=20261209-v42');
  const workspaceCss = fs.readFileSync(new URL('../frontend/css/workspace.css', import.meta.url), 'utf8');
  const editorSource = fs.readFileSync(new URL('../frontend/js/files/editor.js', import.meta.url), 'utf8');

  assert.equal(workspaceCss.includes('.editor-tabs { display: flex; align-items: center; justify-content: space-between;'), false);
  assert.match(workspaceCss, /\.editor-tabs\{display:flex;align-items:stretch;justify-content:flex-start/);
  assert.equal(editorSource.includes('<button class="editor-tab'), false);

  const f1 = { path: 'goose/gnomod.toml', content: 'gno = "0.9"\n' };
  const f2 = { path: 'goose/counter.gno', content: 'package counter\n' };
  const project = {
    tree: {
      files: [f1, f2],
      folders: ['goose'],
      expandedFolders: ['goose'],
      openTabs: [],
    },
  };
  const editor = new ProjectEditor({ querySelector: () => null }, project);
  editor.openFile(project, f1, true);
  assert.equal(editor.activeFile, f1);
  assert.equal(projectTreeActive(project, f1.path), true);

  editor.openFile(project, f2, true);
  assert.equal(editor.activeFile, f2);
  assert.equal(projectTreeActive(project, f1.path), false);
  assert.equal(projectTreeActive(project, f2.path), true);

  // Clicking the already-opened f1 must switch activeFile & tab highlight back to f1.
  editor.openFile(project, f1, false);
  assert.equal(editor.activeFile, f1);
  assert.equal(projectTreeActive(project, f1.path), true);
  assert.equal(projectTreeActive(project, f2.path), false);

  // Closing the active tab switches view to the adjacent open tab.
  editor.closeFile(project, f1.path);
  assert.equal(editor.activeFile, f2);
  assert.equal(projectTreeActive(project, f2.path), true);
});

test('workspace and settings routes are blocked on mobile devices and narrow viewports', async () => {
  const { isMobileDevice } = await import('../frontend/js/tab-guard.js?v=20261207-v35');
  const appSource = fs.readFileSync(new URL('../frontend/app.js', import.meta.url), 'utf8');
  const workspaceCss = fs.readFileSync(new URL('../frontend/css/workspace.css', import.meta.url), 'utf8');

  assert.equal(isMobileDevice({ navigator: { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)' }, innerWidth: 1280 }), true);
  assert.equal(isMobileDevice({ navigator: { userAgentData: { mobile: true } }, innerWidth: 1280 }), true);
  assert.equal(isMobileDevice({ navigator: { userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' }, innerWidth: 390 }), true);
  assert.equal(isMobileDevice({ navigator: { userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' }, innerWidth: 1440 }), false);

  assert.match(appSource, /isMobileDevice\(\)/);
  assert.match(appSource, /renderMobileUnavailable\(app\)/);
  assert.match(appSource, /Not available on mobile/);
  assert.match(workspaceCss, /\.mobile-guard-page/);
});

test('interrupted generation retains continuation payload and supports provider switching', () => {
  const project = {
    id: 'cont-1',
    name: 'Counter',
    prompt: 'Create a counter realm with tests',
    tree: { files: [{ path: 'counter/gnomod.toml', content: 'gno = "0.9"\n', modified: false }], folders: ['counter'], expandedFolders: ['counter'] },
    openTabs: [],
    history: [],
  };
  beginGeneration(project, 'req-a', {
    prompt: 'Create a counter realm with tests',
    providerId: 'prov-claude',
    provider: 'claude',
    model: 'claude-sonnet',
  });
  appendDraft(project, {
    requestId: 'req-a',
    text: '{"summary":"Partial","operations":[{"op":"create","path":"counter/counter.gno","content":"package counter\\nfunc Inc() {',
  });
  setGenerationState(project, 'failed', { code: 'timeout', message: 'Timed out' }, 'req-a');

  const payload = getContinuationPayload(project);
  assert.ok(payload);
  assert.equal(payload.providerId, 'prov-claude');
  assert.equal(payload.provider, 'claude');
  assert.equal(payload.model, 'claude-sonnet');
  assert.equal(payload.prompt, 'Create a counter realm with tests');
  assert.equal(payload.partialFiles['counter/counter.gno'], 'package counter\nfunc Inc() {');

  const continuationPrompt = buildContinuationPrompt(payload);
  assert.match(continuationPrompt, /Continue and complete the previous interrupted Gno contract generation/);
  assert.match(continuationPrompt, /Create a counter realm with tests/);
  assert.match(continuationPrompt, /counter\/counter\.gno/);

  discardDraft(project);
  assert.equal(getContinuationPayload(project), null);

  const workspaceSource = fs.readFileSync(new URL('../frontend/js/views/workspace.js', import.meta.url), 'utf8');
  const createSource = fs.readFileSync(new URL('../frontend/js/views/create.js', import.meta.url), 'utf8');
  assert.match(workspaceSource, /generation-provider-select/);
  assert.match(workspaceSource, /gooseyard:continue-generation/);
  assert.match(workspaceSource, /allowPartial:\s*true/);
  assert.match(createSource, /gooseyard:continue-generation/);
  assert.match(createSource, /buildContinuationPrompt/);
});

test('fix-review supports provider switching, custom instructions, regenerate, and failing test triggers', () => {
  const fixReviewSource = fs.readFileSync(new URL('../frontend/js/fix-review.js', import.meta.url), 'utf8');
  const apiSource = fs.readFileSync(new URL('../frontend/js/api.js', import.meta.url), 'utf8');
  const testViewSource = fs.readFileSync(new URL('../frontend/js/views/test.js', import.meta.url), 'utf8');
  const layoutCss = fs.readFileSync(new URL('../frontend/css/layout.css', import.meta.url), 'utf8');

  assert.match(fixReviewSource, /createElement\(['"]dialog['"]\)/);
  assert.match(fixReviewSource, /\.showModal\(\)/);
  assert.match(fixReviewSource, /dialog\.fix-review-dialog|fix-review-dialog/);
  assert.match(fixReviewSource, /#fix-provider|id="fix-provider"/);
  assert.match(fixReviewSource, /#fix-model|id="fix-model"/);
  assert.match(fixReviewSource, /#fix-instruction|id="fix-instruction"/);
  assert.match(fixReviewSource, /#regenerate-fix|id="regenerate-fix"/);
  assert.match(apiSource, /instruction:\s*payload\.instruction/);
  assert.match(testViewSource, /resolveFailingFile/);
  assert.match(testViewSource, /openFixReview/);
  assert.match(testViewSource, /test-fix-action/);
  assert.match(layoutCss, /dialog\.fix-review-dialog:modal/);
  assert.match(layoutCss, /dialog\.fix-review-dialog::backdrop/);
});

test('all frontend JavaScript files pass ES module syntax check', async () => {
  const { execFileSync } = await import('node:child_process');
  const path = await import('node:path');
  const root = path.default.resolve(new URL('../frontend', import.meta.url).pathname);
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.default.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.js')) files.push(full);
    }
  };
  walk(root);
  assert.ok(files.length > 0);
  for (const file of files) {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  }
});

test('audit and test error states render as compact non-stretching cards', () => {
  const workspaceCss = fs.readFileSync(new URL('../frontend/css/workspace.css', import.meta.url), 'utf8');
  assert.match(workspaceCss, /\.audit-results\.error-state[\s\S]*flex:\s*0 0 auto;\s*min-height:\s*0;\s*height:\s*auto;/);
  assert.match(workspaceCss, /\.backend-failure-inline\s*\{/);
});

test('custom dialog modals replace native confirm and prompt, and project deletion updates local state immediately', async () => {
  const { removeProjectFromList } = await import('../frontend/js/state.js?v=20261209-v39');
  const confirmDialogSource = fs.readFileSync(new URL('../frontend/js/ui/confirm-dialog.js', import.meta.url), 'utf8');
  const workspaceSource = fs.readFileSync(new URL('../frontend/js/views/workspace.js', import.meta.url), 'utf8');
  const explorerSource = fs.readFileSync(new URL('../frontend/js/files/explorer.js', import.meta.url), 'utf8');
  const deploySource = fs.readFileSync(new URL('../frontend/js/views/deploy.js', import.meta.url), 'utf8');
  const auditSource = fs.readFileSync(new URL('../frontend/js/views/audit.js', import.meta.url), 'utf8');

  for (const src of [workspaceSource, explorerSource, deploySource, auditSource]) {
    assert.equal(/\bwindow\.(confirm|prompt|alert)\s*\(/.test(src), false);
  }
  assert.match(confirmDialogSource, /createElement\(['"]dialog['"]\)/);
  assert.match(confirmDialogSource, /\.showModal\(\)/);
  assert.match(confirmDialogSource, /cancelBtn\.autofocus\s*=\s*true/);
  assert.match(workspaceSource, /openConfirmDialog/);
  assert.match(workspaceSource, /renderEmptyWorkspace/);
  assert.match(workspaceSource, /removeProjectFromList/);
  assert.match(explorerSource, /openConfirmDialog/);
  assert.match(deploySource, /openConfirmDialog/);
  assert.match(auditSource, /openPromptDialog/);

  const p1 = { id: 'p1', name: 'One' };
  const p2 = { id: 'p2', name: 'Two' };
  const nonActive = removeProjectFromList([p1, p2], 'p2', 'p1');
  assert.deepEqual(nonActive.remaining.map((p) => p.id), ['p1']);
  assert.equal(nonActive.deletedWasActive, false);
  assert.equal(nonActive.nextActiveProject?.id, 'p1');

  const activeSwitch = removeProjectFromList([p1, p2], 'p1', 'p1');
  assert.deepEqual(activeSwitch.remaining.map((p) => p.id), ['p2']);
  assert.equal(activeSwitch.deletedWasActive, true);
  assert.equal(activeSwitch.nextActiveProject?.id, 'p2');

  const lastDeleted = removeProjectFromList([p1], 'p1', 'p1');
  assert.deepEqual(lastDeleted.remaining, []);
  assert.equal(lastDeleted.deletedWasActive, true);
  assert.equal(lastDeleted.nextActiveProject, null);
});

test('security hardening: backendUrl rejects credentials, backup confirms external backends, audit supports multi-file without raw HTML interpolation, and vault checks all entries', () => {
  const prevWindow = globalThis.window;
  const prevLocal = globalThis.localStorage;
  const prevDoc = globalThis.document;
  try {
    globalThis.localStorage = { getItem: () => null };
    globalThis.document = { querySelector: () => null };
    globalThis.window = {
      location: { protocol: 'https:', hostname: 'frontend.up.railway.app', port: '', search: '?backend=https://user:pass@evil.example/' },
    };
    assert.equal(getBackendBaseUrl(), '');
  } finally {
    globalThis.window = prevWindow;
    globalThis.localStorage = prevLocal;
    globalThis.document = prevDoc;
  }

  const auditSource = fs.readFileSync(new URL('../frontend/js/views/audit.js', import.meta.url), 'utf8');
  const workspaceSource = fs.readFileSync(new URL('../frontend/js/views/workspace.js', import.meta.url), 'utf8');
  const settingsSource = fs.readFileSync(new URL('../frontend/js/views/settings.js', import.meta.url), 'utf8');
  const backupSource = fs.readFileSync(new URL('../frontend/js/backup.js', import.meta.url), 'utf8');
  const keyVaultSource = fs.readFileSync(new URL('../frontend/js/key-vault.js', import.meta.url), 'utf8');

  assert.equal(auditSource.includes('${auditedLabel}'), false);
  assert.match(auditSource, /id="audit-file"/);
  assert.equal(workspaceSource.includes('stageContent.innerHTML = `<div class="stage-placeholder">'), false);
  assert.equal(settingsSource.includes('${options.cancelText'), false);
  assert.equal(settingsSource.includes('${options.placeholder'), false);
  assert.match(backupSource, /validateImportedBackendUrl/);
  assert.match(backupSource, /openConfirmDialog/);
  assert.match(keyVaultSource, /for \(const entry of entries\)/);
});

test('workspace disposes Monaco/create stage cleanly, caches loader, bounds console entries, and avoids per-token bar rebuilds', () => {
  const editorSource = fs.readFileSync(new URL('../frontend/js/files/editor.js', import.meta.url), 'utf8');
  const consoleSource = fs.readFileSync(new URL('../frontend/js/files/console.js', import.meta.url), 'utf8');
  const createSource = fs.readFileSync(new URL('../frontend/js/views/create.js', import.meta.url), 'utf8');
  const workspaceSource = fs.readFileSync(new URL('../frontend/js/views/workspace.js', import.meta.url), 'utf8');

  assert.match(editorSource, /monacoLoadPromise/);
  assert.match(editorSource, /_disposeDiffEditor/);
  assert.match(editorSource, /prevModel\.dispose\(\)/);
  assert.match(consoleSource, /MAX_CONSOLE_ENTRIES/);
  assert.match(consoleSource, /_buildEntryRow/);
  assert.match(createSource, /export function disposeCreate/);
  assert.match(workspaceSource, /if \(stage !== "create"\) disposeCreate\(\)/);
  assert.match(workspaceSource, /bar\.dataset\.status === draft\.status && draft\.status === "generating"/);
});

test('layout.css deduplicates prompt-modal blocks, storage avoids getAll on save, and UX polish/shared helpers are wired', () => {
  const layoutCss = fs.readFileSync(new URL('../frontend/css/layout.css', import.meta.url), 'utf8');
  const storageSource = fs.readFileSync(new URL('../frontend/js/storage.js', import.meta.url), 'utf8');
  const createSource = fs.readFileSync(new URL('../frontend/js/views/create.js', import.meta.url), 'utf8');
  const testSource = fs.readFileSync(new URL('../frontend/js/views/test.js', import.meta.url), 'utf8');
  const auditSource = fs.readFileSync(new URL('../frontend/js/views/audit.js', import.meta.url), 'utf8');
  const settingsSource = fs.readFileSync(new URL('../frontend/js/views/settings.js', import.meta.url), 'utf8');
  const appSource = fs.readFileSync(new URL('../frontend/app.js', import.meta.url), 'utf8');

  const promptBackdropMatches = layoutCss.match(/^\.prompt-modal-backdrop\s*\{/gm) || [];
  assert.equal(promptBackdropMatches.length, 1);

  assert.equal(storageSource.includes("const projects = await readProjectsFromDb().catch(() => memoryGet('gooseyard:v1:projects:list') || []);"), false);
  assert.match(createSource, /const mountPromise = editor\.mount\(\)/);
  assert.match(createSource, /editor-boot-preview/);
  assert.match(createSource, /revealLineInCenter/);
  assert.match(testSource, /appendTextWithFileLinks/);
  assert.match(testSource, /gooseyard:open-stage-location/);
  assert.match(auditSource, /Auditing…/);
  assert.match(settingsSource, /openConfirmDialog/);
  assert.match(settingsSource, /openPromptDialog/);
  assert.match(appSource, /showToast/);
});

test('openSettingsDrawer and renderSettings mount cleanly with all helpers wired', async () => {
  const prevWindow = globalThis.window;
  const prevDoc = globalThis.document;
  const prevLocal = globalThis.localStorage;
  const prevSession = globalThis.sessionStorage;
  const prevDialog = globalThis.HTMLDialogElement;
  const prevCustomEvent = globalThis.CustomEvent;
  const prevGetComputedStyle = globalThis.getComputedStyle;
  const prevIndexedDB = globalThis.indexedDB;

  const memLocal = new Map();
  const memSession = new Map();
  const makeStore = (m) => ({
    get length() { return m.size; },
    key: (i) => [...m.keys()][i] ?? null,
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
  });

  function makeEl(tag = 'div') {
    const attrs = new Map();
    const children = [];
    const el = {
      tagName: String(tag).toUpperCase(),
      id: '',
      className: '',
      value: '',
      checked: false,
      disabled: false,
      hidden: false,
      open: false,
      returnValue: '',
      textContent: '',
      _html: '',
      isConnected: true,
      dataset: {},
      style: { cssText: '' },
      classList: { add() {}, remove() {}, contains: () => false },
      setAttribute(k, v) {
        attrs.set(k, String(v));
        if (k === 'id') this.id = String(v);
      },
      getAttribute(k) { return attrs.get(k) ?? null; },
      hasAttribute(k) { return attrs.has(k); },
      removeAttribute(k) {
        attrs.delete(k);
        if (k === 'open') this.open = false;
      },
      addEventListener() {},
      removeEventListener() {},
      append(...nodes) { children.push(...nodes); },
      appendChild(node) { children.push(node); return node; },
      replaceChildren(...nodes) { children.splice(0, children.length, ...nodes); },
      remove() {
        this.isConnected = false;
        const idx = childrenByBody.indexOf(this);
        if (idx >= 0) childrenByBody.splice(idx, 1);
      },
      showModal() { this.open = true; },
      close() { this.open = false; },
      focus() { el._focused = true; },
      scrollIntoView() {},
      querySelector(sel) {
        if (sel === '#settings-drawer') {
          return childrenByBody.find((node) => node.id === 'settings-drawer') || null;
        }
        const m = sel.match(/^#([A-Za-z0-9_-]+)$/);
        if (m) {
          const targetId = m[1];
          const found = byId.get(targetId);
          if (found) return found;
          const node = makeEl('div');
          node.id = targetId;
          byId.set(targetId, node);
          return node;
        }
        return null;
      },
      querySelectorAll() { return []; },
      get innerHTML() { return this._html; },
      set innerHTML(v) {
        this._html = String(v);
        for (const match of this._html.matchAll(/id="([^"]+)"/g)) {
          if (!byId.has(match[1])) {
            const stub = makeEl('div');
            stub.id = match[1];
            byId.set(match[1], stub);
          }
        }
      },
    };
    return el;
  }

  const byId = new Map();
  const childrenByBody = [];
  const docEl = makeEl('body');
  docEl.appendChild = (node) => {
    node.isConnected = true;
    childrenByBody.push(node);
    if (node.id) byId.set(node.id, node);
    return node;
  };

  try {
    globalThis.indexedDB = undefined;
    globalThis.localStorage = makeStore(memLocal);
    globalThis.sessionStorage = makeStore(memSession);
    globalThis.HTMLDialogElement = class { constructor() {} };
    globalThis.CustomEvent = class { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } };
    globalThis.getComputedStyle = () => ({ display: 'none' });
    globalThis.document = {
      body: docEl,
      addEventListener() {},
      removeEventListener() {},
      createElement: (tag) => makeEl(tag),
      createElementNS: (_ns, tag) => makeEl(tag),
      querySelector: (sel) => docEl.querySelector(sel),
      querySelectorAll: () => [],
    };
    globalThis.window = {
      localStorage: globalThis.localStorage,
      sessionStorage: globalThis.sessionStorage,
      setTimeout: () => 1,
      clearTimeout() {},
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() {},
    };

    const { openSettingsDrawer, renderSettings } = await import('../frontend/js/views/settings.js');
    const providersMod = await import('../frontend/js/providers.js');

    const trigger = makeEl('button');
    await openSettingsDrawer({ section: 'providers', trigger });
    const drawer = byId.get('settings-drawer');
    assert.ok(drawer);
    assert.equal(drawer.open, true);
    assert.equal(trigger.getAttribute('aria-expanded'), 'true');
    assert.equal(byId.get('add-provider')?._focused, true);

    byId.get('add-provider')._focused = false;
    await openSettingsDrawer('providers');
    assert.equal(byId.get('add-provider')?._focused, true);

    const app = makeEl('div');
    await renderSettings(app);
    assert.match(app.innerHTML, /class="settings-page"/);

    // Verify provider priority ranking and failover payload builder remain intact.
    const ds = await providersMod.saveProvider({ kind: 'deepseek', label: 'Primary DS', modelId: 'deepseek-chat', fallbackModels: 'deepseek-reasoner' });
    const gem = await providersMod.saveProvider({ kind: 'gemini', label: 'Backup Gemini', modelId: 'gemini-2.5-flash' });
    await providersMod.setKey(ds.id, 'sk-ds-test', 'session');
    await providersMod.setKey(gem.id, 'sk-gem-test', 'session');
    await providersMod.setActive(ds.id);
    const listBefore = await providersMod.list();
    assert.equal(listBefore.length >= 2, true);
    const tail = listBefore[listBefore.length - 1];
    const tailPrevIndex = listBefore.length - 1;
    await providersMod.moveProvider(tail.id, 'up');
    const listAfter = await providersMod.list();
    assert.equal(listAfter[tailPrevIndex - 1].id, tail.id);
    const failover = await providersMod.buildFailoverPayload({ primaryId: ds.id, primaryKind: ds.kind, primaryModel: ds.modelId, primaryKey: 'sk-ds-test' });
    assert.equal(failover.auto_switch, true);
    assert.equal(Array.isArray(failover.fallback_models), true);
    assert.equal(failover.fallback_providers.length >= 1, true);
  } finally {
    globalThis.window = prevWindow;
    globalThis.document = prevDoc;
    globalThis.localStorage = prevLocal;
    globalThis.sessionStorage = prevSession;
    globalThis.HTMLDialogElement = prevDialog;
    globalThis.CustomEvent = prevCustomEvent;
    globalThis.getComputedStyle = prevGetComputedStyle;
    globalThis.indexedDB = prevIndexedDB;
  }
});

test('fix-review marks accepted audit findings as fixed and layout.css hides empty-provider notice and styles disabled buttons', () => {
  const fixReviewSource = fs.readFileSync(new URL('../frontend/js/fix-review.js', import.meta.url), 'utf8');
  const auditSource = fs.readFileSync(new URL('../frontend/js/views/audit.js', import.meta.url), 'utf8');
  const apiSource = fs.readFileSync(new URL('../frontend/js/api.js', import.meta.url), 'utf8');
  const layoutCss = fs.readFileSync(new URL('../frontend/css/layout.css', import.meta.url), 'utf8');

  assert.match(fixReviewSource, /status:\s*"fixed"/);
  assert.match(auditSource, /onApplied:\s*\(\)\s*=>\s*renderFindings/);
  assert.match(apiSource, /isModuleMeta/);
  assert.match(layoutCss, /\.prompt-empty-provider\[hidden\]\s*\{\s*display:\s*none\s*!important;\s*\}/);
  assert.match(layoutCss, /\.button:disabled/);
});

test('extractAffectedRegion and applyAffectedPatch scope fixes and splice edited snippet cleanly', async () => {
  const { extractAffectedRegion, applyAffectedPatch } = await import('../frontend/js/fix-review.js');
  const fullFile = [
    'package goose',
    '',
    'var count int64',
    '',
    '// Increment bumps the counter.',
    'func Increment(cur realm) {',
    '\tcount++',
    '}',
    '',
    'func Render(_ string) string {',
    '\treturn "ok"',
    '}',
  ].join('\n');

  const region = extractAffectedRegion(fullFile, {
    finding: { line: 7, title: 'Missing Access Control' },
  });
  assert.equal(region.isFullFile, false);
  assert.equal(region.startLine, 5);
  assert.equal(region.endLine, 8);
  assert.equal(region.snippet.includes('package goose'), false);
  assert.equal(region.snippet.includes('func Render'), false);
  assert.equal(region.snippet.includes('func Increment(cur realm)'), true);

  const editedSnippet = [
    '// Increment bumps the counter safely.',
    'func Increment(cur realm) {',
    '\tassertAdmin()',
    '\tcount++',
    '}',
  ].join('\n');
  const patched = applyAffectedPatch(fullFile, region, editedSnippet);
  assert.equal(patched.includes('package goose\n\nvar count int64\n\n// Increment bumps the counter safely.\nfunc Increment(cur realm)'), true);
  assert.equal(patched.endsWith('func Render(_ string) string {\n\treturn "ok"\n}'), true);

  const fromTest = extractAffectedRegion(fullFile, {
    testFailure: 'goose/counter.gno:11:2: expected panic',
  });
  assert.equal(fromTest.isFullFile, false);
  assert.equal(fromTest.startLine, 10);
  assert.equal(fromTest.endLine, 12);
});

test('incremental appendDraft matches full parseDraftFiles across split escapes and multi-file streams', async () => {
  const { beginGeneration, appendDraft, parseDraftFiles } = await import('../frontend/js/generation-stream.js');
  const fullPayload = JSON.stringify({
    summary: 'ok',
    operations: [
      { op: 'create', path: 'vault/vault.gno', content: 'package vault\n// Escaped \\u0041\nfunc Ping() string { return "ok" }\n', reason: 'main' },
      { op: 'create', path: 'tests/vault_test.gno', content: 'package vault\nimport "testing"\nfunc TestPing(t *testing.T) {}\n', reason: 'test' },
    ],
  });
  const p = { id: 'stream-par-test', tree: { files: [] } };
  beginGeneration(p, 'req-stream-par');
  // Split at 5-byte chunks so escapes like \n and \u0041 split across boundaries.
  for (let i = 0; i < fullPayload.length; i += 5) {
    appendDraft(p, { requestId: 'req-stream-par', text: fullPayload.slice(i, i + 5) });
  }
  const incremental = p.generationDraft.files;
  const parsed = parseDraftFiles(p.generationDraft.raw);
  assert.deepEqual(incremental, parsed);
});

test('audit works without API key via static AST summary, pre-ready Accept fix, and cached Settings providers', async () => {
  const auditSource = fs.readFileSync(new URL('../frontend/js/views/audit.js', import.meta.url), 'utf8');
  const fixReviewSource = fs.readFileSync(new URL('../frontend/js/fix-review.js', import.meta.url), 'utf8');
  const promptModalSource = fs.readFileSync(new URL('../frontend/js/prompt-modal.js', import.meta.url), 'utf8');
  const { extractAffectedRegion } = await import('../frontend/js/fix-review.js');

  assert.equal(auditSource.includes('id="audit-api-key"'), false);
  assert.equal(fixReviewSource.includes('id="fix-api-key"'), false);
  assert.equal(promptModalSource.includes('id="prompt-api-key"'), false);
  assert.match(auditSource, /suggested_fix_code/);
  assert.match(auditSource, /finding-accept-action/);
  assert.match(auditSource, /audit-open-settings/);
  assert.match(fixReviewSource, /initialQuickFix/);
  assert.match(promptModalSource, /getConfigurationStatus/);
  assert.match(auditSource, /export-audit-report/);
  assert.match(auditSource, /buildAuditMarkdownReport/);
  assert.match(auditSource, /renderAuditSummary/);

  const counterFile = [
    'package goose',
    '',
    'var count int64',
    '',
    '// Read returns counter.',
    'func Read() int64 {',
    '\treturn count',
    '}',
    '',
    '// Increment updates counter.',
    'func Increment() {',
    '\tcount++',
    '}',
    '',
    'func Render(_ string) string {',
    '\treturn "ok"',
    '}',
  ].join('\n');

  // Even if finding.line is 0, access-control findings should isolate Increment() instead of Read()/Render().
  const region = extractAffectedRegion(counterFile, {
    finding: { line: 0, title: 'Missing Access Control' },
  });
  assert.equal(region.isFullFile, false);
  assert.equal(region.snippet.includes('func Increment()'), true);
  assert.equal(region.snippet.includes('func Read()'), false);
  assert.equal(region.snippet.includes('func Render'), false);
});
