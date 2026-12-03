import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
  packageDirectories,
  packageFiles,
  slugName,
  validatePath,
} from '../frontend/js/files/model.js';
import { beginGeneration, appendDraft, setGenerationState, parseDraftFiles, hasDraft, assertSavedCode } from '../frontend/js/generation-stream.js';
import { renderBrandLogo, MAX_ACTIVE_WORKSPACE_TABS } from '../frontend/js/tab-guard.js';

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
