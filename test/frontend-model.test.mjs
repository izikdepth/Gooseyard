import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  packageDirectories,
  packageFiles,
  slugName,
  validatePath,
} from '../frontend/js/files/model.js';

const projectWith = (paths) => ({
  id: 'test',
  name: 'test',
  tree: { files: paths.map((path) => ({ path, content: 'package x' })) },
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

test('validatePath rejects traversal and invalid names', () => {
  assert.equal(validatePath('vault/vault.gno'), null);
  assert.ok(validatePath('/abs/path'));
  assert.ok(validatePath('a/../b'));
  assert.ok(validatePath('a\\b'));
  assert.ok(validatePath(''));
});
