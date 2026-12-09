// Creates, validates, and restores Gooseyard JSON backups.
import * as storage from './storage.js';
import * as providers from './providers.js?v=20261209-v41';
import { openConfirmDialog } from './ui/confirm-dialog.js?v=20261209-v40';

function validateImportedBackendUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return { url: '', external: false };
  try {
    const url = new URL(raw.trim());
    const local = ['localhost', '127.0.0.1', '::1'].includes(url.hostname);
    if (url.username || url.password) return { url: '', external: false };
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) return { url: '', external: false };
    const normalized = url.toString().replace(/\/+$/, '');
    const sameOrigin = typeof window !== 'undefined' && window.location?.origin && url.origin === window.location.origin;
    return { url: normalized, external: !local && !sameOrigin };
  } catch {
    return { url: '', external: false };
  }
}

export async function createBackup(includeKeys) {
  const providerItems = await storage.get('providers.list', []);
  const providerBackup = [];
  for (const providerItem of providerItems) {
    const copy = { id: providerItem.id, label: providerItem.label, kind: providerItem.kind, modelId: providerItem.modelId };
    if (includeKeys) copy.apiKey = await providers.getKey(providerItem.id);
    providerBackup.push(copy);
  }

  return {
    schemaVersion: 1,
    app: 'Gooseyard',
    exportedAt: new Date().toISOString(),
    settings: {
      network: await storage.get('settings.network', 'testnet'),
      backendUrl: await storage.get('settings.backendUrl', ''),
      editorPreferences: await storage.get('settings.editorPreferences', {}),
      layout: await storage.get('settings.layout', {}),
      activeProvider: await storage.get('providers.active', '')
    },
    providers: providerBackup,
    projects: await storage.projects.list(),
    includesApiKeys: Boolean(includeKeys)
  };
}

export function downloadBackup(backup) {
  const date = new Date().toISOString().slice(0, 10);
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `gooseyard-backup-${date}.json`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export function validateBackup(backup) {
  if (!backup || typeof backup !== 'object') throw new Error('The backup is not a JSON object.');
  if (backup.app !== 'Gooseyard') throw new Error('This file is not a Gooseyard backup.');
  if (backup.schemaVersion !== 1) throw new Error(`Unsupported backup schema version: ${String(backup.schemaVersion)}.`);
  if (!Array.isArray(backup.projects) || !Array.isArray(backup.providers)) throw new Error('The backup projects or providers section is invalid.');
  return { projects: backup.projects.length, providers: backup.providers.length };
}

export async function importBackup(backup, mode) {
  validateBackup(backup);
  if (mode === 'replace') {
    const existing = await storage.projects.list();
    for (const project of existing) await storage.projects.delete(project.id);
  }

  for (const project of backup.projects) {
    const existing = await storage.projects.get(project.id);
    if (existing && existing.updatedAt && project.updatedAt && existing.updatedAt > project.updatedAt && mode === 'merge') continue;
    await storage.projects.save(project);
  }

  if (mode === 'replace') await storage.set('providers.list', []);
  const existingProviders = mode === 'merge' ? await storage.get('providers.list', []) : [];
  const providerIds = new Set(existingProviders.map((provider) => provider.id));
  for (const provider of backup.providers) {
    if (provider.id && providerIds.has(provider.id) && mode === 'merge') continue;
    const copy = { id: provider.id, label: provider.label, kind: provider.kind, modelId: provider.modelId };
    existingProviders.push(copy);
    // Restored keys live in session storage only; they are never persisted plaintext.
    if (provider.apiKey) await providers.setKey(copy.id, provider.apiKey, 'session');
  }
  await storage.set('providers.list', existingProviders);
  if (backup.settings?.network === 'testnet' || backup.settings?.network === 'mainnet') await storage.set('settings.network', backup.settings.network);
  const importedBackend = validateImportedBackendUrl(backup.settings?.backendUrl);
  if (importedBackend.url) {
    const allow = !importedBackend.external || await openConfirmDialog({
      title: 'Trust custom backend URL?',
      message: `This backup specifies an external backend URL (${importedBackend.url}), which will receive your API requests and keys. Keep it?`,
      confirmLabel: 'Use this backend',
      cancelLabel: 'Keep current backend',
      tone: 'danger',
    });
    if (allow) await storage.set('settings.backendUrl', importedBackend.url);
  }
  if (backup.settings?.editorPreferences) await storage.set('settings.editorPreferences', backup.settings.editorPreferences);
  if (backup.settings?.layout) await storage.set('settings.layout', backup.settings.layout);
  await storage.set('backup.lastBackupAt', new Date().toISOString());
}
