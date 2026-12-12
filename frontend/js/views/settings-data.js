import * as storage from '../storage.js';
import * as providers from '../providers.js';
import * as backup from '../backup.js';

export function attachLightDismissFallback(dialog, onDismiss) {
  if ('closedBy' in HTMLDialogElement.prototype) return;
  const outside = (event) => {
    const rect = dialog.getBoundingClientRect();
    return (
      event.clientX < rect.left ||
      event.clientX > rect.right ||
      event.clientY < rect.top ||
      event.clientY > rect.bottom
    );
  };
  let pressedOutside = false;
  dialog.addEventListener('pointerdown', (event) => {
    pressedOutside = outside(event);
  });
  dialog.addEventListener('pointerup', (event) => {
    if (pressedOutside && outside(event)) onDismiss();
  });
}

export function buildDataSectionInnerMarkup() {
  return `
    <div id="storage-status" class="storage-status">Checking storage...</div>
    <div id="storage-backup-line" class="storage-backup-line"></div>
    <div class="storage-details" id="storage-details" hidden>
      <div class="storage-meter-row"><span id="storage-used-label">0 KB used</span><span id="storage-quota-label">Quota unknown</span></div>
      <div class="storage-meter" role="progressbar" aria-label="Browser storage used" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><span id="storage-meter-fill"></span></div>
      <div id="storage-protection" class="storage-protection"></div>
    </div>
    <div class="backup-row">
      <div class="backup-actions"><button id="export-data" class="button button-secondary" type="button">Export</button><button id="import-data" class="button button-secondary" type="button">Import</button><label class="backup-key-choice" for="include-api-keys"><input id="include-api-keys" type="checkbox" /><span>Include API keys</span></label></div>
      <input id="import-file" type="file" accept="application/json,.json" hidden />
      <small id="key-export-warning" class="key-export-warning" hidden>Anyone with this file can use your keys.</small>
    </div>
    <div class="danger-zone">
      <div class="danger-zone-row"><div><h3>Remove all saved API keys</h3><p>Remove keys from every provider configuration.</p></div><button id="remove-all-keys" class="button button-danger-ghost" type="button">Remove saved keys</button></div>
      <div class="danger-zone-row"><div><h3>Delete all local data</h3><p>Permanently remove projects, settings, providers, and saved keys.</p></div><button id="delete-all-data" class="button button-danger-ghost" type="button">Delete all local data</button></div>
    </div>
  `;
}

export function openConfirmation(options) {
  const modal = document.createElement('dialog');
  modal.className = 'settings-dialog settings-confirm-dialog';
  modal.setAttribute('aria-labelledby', 'settings-confirm-title');
  modal.setAttribute('closedby', 'any');
  modal.innerHTML = `<h1 id="settings-confirm-title"></h1><p></p><div class="wallet-confirm-actions"><button class="button button-secondary cancel-confirm" type="button" autofocus>${options.cancelText || 'Cancel'}</button><button class="button ${options.danger ? 'button-danger' : 'button-primary'} confirm-action" type="button">${options.confirmText || 'Confirm'}</button></div>`;
  modal.querySelector('#settings-confirm-title').textContent = options.title;
  modal.querySelector('p').textContent = options.text;
  document.body.appendChild(modal);

  const closeWith = (value) => {
    if (typeof modal.close === 'function' && modal.open) modal.close(value);
    else modal.remove();
  };

  modal.querySelector('.cancel-confirm').addEventListener('click', () => closeWith('cancel'));
  modal.querySelector('.confirm-action').addEventListener('click', () => closeWith('confirm'));
  attachLightDismissFallback(modal, () => closeWith(''));

  modal.addEventListener('close', async () => {
    const result = modal.returnValue;
    modal.returnValue = '';
    modal.remove();
    if (result === 'confirm') await options.onConfirm?.();
    else if (result === 'cancel') await options.onCancel?.();
  });

  try {
    if (typeof modal.showModal === 'function') modal.showModal();
    else modal.setAttribute('open', '');
  } catch (_error) {
    modal.setAttribute('open', '');
  }
}

export function openTextConfirmation(options) {
  const modal = document.createElement('dialog');
  modal.className = 'settings-dialog settings-confirm-dialog';
  modal.setAttribute('aria-labelledby', 'settings-text-title');
  modal.setAttribute('closedby', 'any');
  modal.innerHTML = `<h1 id="settings-text-title"></h1><p></p><form method="dialog"><label class="settings-confirm-input"><span>${options.placeholder || 'Confirmation'}</span><input type="${options.password ? 'password' : 'text'}" autocomplete="off" autofocus /></label><div class="wallet-confirm-actions"><button class="button button-secondary cancel-confirm" type="button">Cancel</button><button class="button button-danger confirm-action" type="submit">${options.confirmText || 'Delete'}</button></div></form>`;
  modal.querySelector('#settings-text-title').textContent = options.title;
  modal.querySelector('p').textContent = options.text;
  const form = modal.querySelector('form');
  const input = modal.querySelector('input');
  const confirm = modal.querySelector('.confirm-action');
  const deleteType = options.title.includes('Delete all');
  if (deleteType) input.placeholder = 'DELETE';
  confirm.disabled = deleteType;
  input.addEventListener('input', () => { confirm.disabled = deleteType ? input.value !== 'DELETE' : !input.value.trim(); });
  document.body.appendChild(modal);

  const closeWith = (value) => {
    if (typeof modal.close === 'function' && modal.open) modal.close(value);
    else modal.remove();
  };

  modal.querySelector('.cancel-confirm').addEventListener('click', () => closeWith(''));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!confirm.disabled) closeWith('confirm');
  });
  attachLightDismissFallback(modal, () => closeWith(''));

  modal.addEventListener('close', async () => {
    const result = modal.returnValue;
    const value = input.value;
    modal.returnValue = '';
    modal.remove();
    if (result === 'confirm') await options.onConfirm?.(value);
  });

  try {
    if (typeof modal.showModal === 'function') modal.showModal();
    else modal.setAttribute('open', '');
  } catch (_error) {
    modal.setAttribute('open', '');
  }
  input.focus();
}

export function mountDataSettingsHandlers(root, { refreshStorage, renderProviderList, markSaveError, notifyProvidersChanged }) {
  const includeKeys = root.querySelector('#include-api-keys');
  const exportButton = root.querySelector('#export-data');
  const keyWarning = root.querySelector('#key-export-warning');
  includeKeys?.addEventListener('change', () => {
    const checked = includeKeys.checked;
    if (exportButton) exportButton.textContent = checked ? 'Export with API keys' : 'Export';
    if (keyWarning) keyWarning.hidden = !checked;
  });

  exportButton?.addEventListener('click', async () => {
    try {
      const backupData = await backup.createBackup(Boolean(includeKeys?.checked));
      backup.downloadBackup(backupData);
      await storage.set('backup.lastBackupAt', new Date().toISOString());
      await refreshStorage();
      window.dispatchEvent(new CustomEvent('gooseyard:toast', { detail: 'Backup exported' }));
    } catch (error) {
      markSaveError(error.message || 'Could not export data');
    }
  });

  async function afterImport() {
    await renderProviderList();
    await refreshStorage();
    notifyProvidersChanged();
    window.dispatchEvent(new CustomEvent('gooseyard:toast', { detail: 'Backup imported' }));
  }

  root.querySelector('#import-data')?.addEventListener('click', () => root.querySelector('#import-file')?.click());
  root.querySelector('#import-file')?.addEventListener('change', async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const backupData = JSON.parse(await file.text());
      const summary = backup.validateBackup(backupData);
      openConfirmation({
        title: 'Import backup?',
        text: `Found ${summary.projects} projects and ${summary.providers} providers. Replace existing data or merge it?`,
        confirmText: 'Replace',
        cancelText: 'Merge',
        danger: false,
        onConfirm: async () => { await backup.importBackup(backupData, 'replace'); await afterImport(); },
        onCancel: async () => { await backup.importBackup(backupData, 'merge'); await afterImport(); }
      });
    } catch (error) {
      markSaveError(error.message || 'Could not import data');
    } finally {
      event.target.value = '';
    }
  });

  root.querySelector('#remove-all-keys')?.addEventListener('click', () => {
    openConfirmation({
      title: 'Remove all saved API keys?',
      text: 'Remove API keys from every provider. Provider settings will remain.',
      confirmText: 'Remove keys',
      danger: true,
      onConfirm: async () => {
        await providers.removeAllKeys();
        await renderProviderList();
        await refreshStorage();
        notifyProvidersChanged();
        window.dispatchEvent(new CustomEvent('gooseyard:toast', { detail: 'All saved API keys removed' }));
      }
    });
  });

  root.querySelector('#delete-all-data')?.addEventListener('click', () => {
    openTextConfirmation({
      title: 'Delete all local data?',
      text: 'Type DELETE to permanently remove all Gooseyard local data.',
      onConfirm: async () => {
        const keys = await storage.list();
        for (const entry of keys) await storage.remove(entry.key);
        const projects = await storage.projects.list();
        for (const project of projects) await storage.projects.delete(project.id);
        window.location.reload();
      }
    });
  });
}

export async function renderStorageStatus(root) {
  const scope = root || document;
  const status = scope.querySelector('#storage-status');
  const details = scope.querySelector('#storage-details');
  const summaryLine = scope.querySelector('#settings-data-summary');
  if (!status || !details) return;
  status.textContent = 'Checking storage...';

  const timeout = new Promise((resolve) => window.setTimeout(() => resolve({ timeout: true }), 2500));
  try {
    const result = await Promise.race([storage.storageStatus(), timeout]);
    if (result.timeout) throw new Error('Storage status timed out');

    const [lastBackup, projects, providerItems] = await Promise.all([
      storage.get('backup.lastBackupAt', ''),
      storage.projects.list(),
      providers.list()
    ]);
    const used = Number(result.usage || 0);
    const quota = Number(result.quota || 0);
    const usedText = used >= 1024 * 1024
      ? `${(used / 1024 / 1024).toFixed(1)} MB`
      : `${Math.max(0, Math.round(used / 1024))} KB`;
    const projectCount = `${projects.length} ${projects.length === 1 ? 'project' : 'projects'}`;
    const providerCount = `${providerItems.length} ${providerItems.length === 1 ? 'provider' : 'providers'}`;

    let backupText = 'No backup yet';
    if (lastBackup) {
      const age = Math.max(0, Date.now() - new Date(lastBackup).getTime());
      const minutes = Math.floor(age / 60000);
      backupText = minutes < 1 ? 'Backup 1 minute ago' : minutes < 60
        ? `Backup ${minutes} ${minutes === 1 ? 'minute' : 'minutes'} ago`
        : age < 86400000
          ? `Backup ${Math.floor(age / 3600000)} ${Math.floor(age / 3600000) === 1 ? 'hour' : 'hours'} ago`
          : `Backup ${Math.floor(age / 86400000)} ${Math.floor(age / 86400000) === 1 ? 'day' : 'days'} ago`;
    }

    status.textContent = `${usedText} used`;
    if (summaryLine) summaryLine.textContent = `${usedText} used · ${backupText} · ${projectCount}`;
    const backupLine = scope.querySelector('#storage-backup-line');
    if (backupLine) backupLine.textContent = `${backupText} · ${projectCount} · ${providerCount}`;
    const usedLabel = scope.querySelector('#storage-used-label');
    if (usedLabel) usedLabel.textContent = usedText;

    const meterRow = scope.querySelector('.storage-meter-row');
    const meter = scope.querySelector('.storage-meter');
    if (meterRow && meter) {
      if (quota > 0 && used / quota > 0.5) {
        const percent = Math.min(100, Math.round((used / quota) * 100));
        const quotaText = quota >= 1024 * 1024
          ? `${Math.max(1, Math.round(quota / 1024 / 1024))} MB quota`
          : `${Math.max(1, Math.round(quota / 1024))} KB quota`;
        meterRow.querySelector('#storage-quota-label').textContent = quotaText;
        meterRow.hidden = false;
        meter.hidden = false;
        meter.setAttribute('aria-valuenow', String(percent));
        const fill = scope.querySelector('#storage-meter-fill');
        if (fill) fill.style.width = `${percent}%`;
      } else {
        meterRow.hidden = true;
        meter.hidden = true;
      }
    }

    const protection = scope.querySelector('#storage-protection');
    if (protection) {
      protection.replaceChildren();
      if (result.persisted === true) {
        const badge = document.createElement('span');
        badge.className = 'storage-protected-label';
        badge.textContent = 'Protected';
        protection.appendChild(badge);
      } else {
        const warning = document.createElement('div');
        warning.className = 'storage-warning-note';
        warning.innerHTML = '<span aria-hidden="true">⚠</span><span>Your browser may clear this data when space is low</span>';
        const protect = document.createElement('button');
        protect.type = 'button';
        protect.className = 'button button-ghost button-small';
        protect.textContent = 'Request protection';
        protect.addEventListener('click', async () => {
          let allowed = false;
          try { allowed = await storage.requestPersistenceOnce(); } catch (_error) {}
          const resultLabel = document.createElement('span');
          resultLabel.className = allowed ? 'storage-protected-label' : 'storage-declined-label';
          resultLabel.textContent = allowed ? 'Protected' : 'Your browser declined';
          protection.replaceChildren(resultLabel);
        });
        protection.append(warning, protect);
      }
    }
    details.hidden = false;
  } catch (_error) {
    status.textContent = "Storage information isn't available in this browser";
    details.hidden = true;
  }
}
