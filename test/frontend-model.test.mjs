import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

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
} from '../frontend/js/generation-stream.js';
import { renderBrandLogo, MAX_ACTIVE_WORKSPACE_TABS } from '../frontend/js/tab-guard.js';
import {
  PROVIDER_PRESETS,
  isKeyOptionalProvider,
  list as listProviders,
  saveProvider,
  getActive as getActiveProvider,
  setKey as setProviderKey,
  getKey as getProviderKey,
  deleteProvider,
} from '../frontend/js/providers.js?v=20261203-providers2';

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
  assert.equal(slugName('!!!'), 'nubia_contract');
  assert.equal(slugName(''), 'nubia_contract');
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
  assert.match(html, /nubia-logo-128\.webp/);
  assert.match(html, /nubia-logo-128\.png/);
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
    globalThis.localStorage.setItem('nubia:v1:providers.list', JSON.stringify({ broken: true }));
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
