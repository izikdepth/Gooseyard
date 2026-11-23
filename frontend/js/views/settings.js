import { checkBackend } from '../api.js';
import { getNetwork } from '../config/networks.js';
import * as wallet from '../wallet.js';
import * as storage from '../storage.js';
import * as providers from '../providers.js';
import * as backup from '../backup.js';
import * as keyVault from '../key-vault.js';

export async function renderSettings(app) {
  const settings = {
    network: await storage.get('settings.network', 'testnet'),
    wallet: await storage.get('wallet.wasConnectedAddress', '')
  };

  app.innerHTML = `
    <main class="settings-page">
      <header class="settings-header">
        <a class="brand" href="#/app" aria-label="Back to workspace"><span class="brand-mark" aria-hidden="true">N</span><span>Nubia</span></a>
        <a class="text-button" href="#/app">← Back to workspace</a>
      </header>
      <div class="settings-content">
        <div class="settings-heading"><div class="eyebrow"><span></span> Workspace configuration</div><h1>Settings</h1><p>Configure the network and wallet used by Nubia.</p></div>
        <form id="settings-form" class="settings-form">
          <section class="settings-section"><div><h2>Backend</h2><p>Backend connection status.</p></div><div class="field-stack"><div id="connection-state" class="connection-state">Checking connection…</div></div></section>
          <section class="settings-section"><div><h2>Network</h2><p>Used for creating, testing, auditing, and deploying contracts.</p></div><div class="field-stack"><label for="network">Active network</label><select id="network" name="network"><option value="testnet">Testnet (Onyx)</option><option value="mainnet">Mainnet</option></select><small class="field-note">Mainnet uses real funds and is never selected automatically.</small></div></section>
          <section class="settings-section"><div><h2>Adena wallet</h2><p>Browser wallet for Gno signing.</p></div><div class="field-stack"><div id="wallet-state" class="wallet-state"><span class="status-dot"></span><span>Checking Adena…</span></div><button id="connect-wallet" class="button button-secondary" type="button">Connect wallet</button></div></section>
          <section class="settings-section"><div><h2>AI providers</h2><p>Add provider endpoints, models, and session-safe API keys.</p></div><div class="field-stack"><div id="provider-list" class="provider-list"></div><button id="add-provider" class="button button-secondary" type="button">Add provider</button><button id="remove-all-keys" class="text-button provider-remove-all" type="button">Remove all my keys</button></div></section>
          <section class="settings-section"><div><h2>Data and storage</h2><p>Everything stays in this browser. Clearing site data, switching devices, or using private windows can remove it.</p></div><div class="field-stack"><div id="storage-status" class="storage-status">Checking storage…</div><div class="backup-row"><label class="backup-key-choice"><input id="include-api-keys" type="checkbox" /><span>Include API keys (anyone with this file can use them)</span></label><button id="export-data" class="button button-secondary" type="button">Export data</button><button id="import-data" class="button button-secondary" type="button">Import data</button><input id="import-file" type="file" accept="application/json,.json" hidden /></div><button id="delete-all-data" class="text-button danger" type="button">Delete all local data</button></div></section>
          <div class="settings-actions"><button class="button button-primary" type="submit">Save settings</button></div>
        </form>
      </div>
    </main>
  `;

  document.querySelector('#network').value = wallet.getState().selectedNetwork;

  const connectionState = document.querySelector('#connection-state');
  try {
    await checkBackend();
    connectionState.textContent = 'Connected — backend is reachable';
    connectionState.className = 'connection-state connected';
  } catch (error) {
    connectionState.textContent = error.message;
    connectionState.className = 'connection-state error';
  }

  updateWalletState(settings.wallet);

  document.querySelector('#connect-wallet').addEventListener('click', async () => {
    try {
      const result = await wallet.connect();
      if (!result.ok) throw new Error(result.error);
      settings.wallet = result.address;
      await storage.set('wallet.wasConnectedAddress', result.address);
      updateWalletState(result.address);
    } catch (error) {
      updateWalletState('', error.message);
    }
  });

  document.querySelector('#settings-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const networkKey = String(form.get('network'));

    if (networkKey !== 'testnet' && networkKey !== 'mainnet') {
      document.querySelector('#network').value = wallet.getState().selectedNetwork;
      window.dispatchEvent(new CustomEvent('nubia:toast', { detail: 'Unsupported network.' }));
      return;
    }

    const result = await wallet.switchNetwork(networkKey);
    if (!result.ok) {
      document.querySelector('#network').value = wallet.getState().selectedNetwork;
      window.dispatchEvent(new CustomEvent('nubia:toast', { detail: result.error }));
      return;
    }

    settings.network = networkKey;
    await storage.set('settings.network', networkKey);
    window.dispatchEvent(new CustomEvent('nubia:toast', { detail: `Network changed to ${getNetwork(networkKey).label}` }));
  });

  await renderProviderList();

  document.querySelector('#add-provider').addEventListener('click', () => openProviderEditor());
  document.querySelector('#remove-all-keys').addEventListener('click', async () => {
    if (!window.confirm('Remove API keys for every provider?')) return;
    await providers.removeAllKeys();
    await renderProviderList();
    window.dispatchEvent(new CustomEvent('nubia:toast', { detail: 'All API keys removed' }));
  });

  wallet.subscribe((state) => {
    document.querySelector('#network').value = state.selectedNetwork;
    if (state.connected && state.address) updateWalletState(state.address);
    else if (state.status === 'disconnected') updateWalletState('', 'Disconnected from Nubia');
  });

  document.querySelector('#export-data').addEventListener('click', async () => {
    const includeKeys = document.querySelector('#include-api-keys').checked;
    const backupData = await backup.createBackup(includeKeys);
    backup.downloadBackup(backupData);
    await storage.set('backup.lastBackupAt', new Date().toISOString());
    await renderStorageStatus();
  });

  document.querySelector('#import-data').addEventListener('click', () => document.querySelector('#import-file').click());
  document.querySelector('#import-file').addEventListener('change', async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const backupData = JSON.parse(await file.text());
      const summary = backup.validateBackup(backupData);
      const mode = window.confirm(`Found ${summary.projects} projects and ${summary.providers} providers.\n\nPress OK to replace existing data, or Cancel to merge it.`) ? 'replace' : 'merge';
      await backup.importBackup(backupData, mode);
      await renderStorageStatus();
      window.dispatchEvent(new CustomEvent('nubia:toast', { detail: 'Backup imported' }));
    } catch (error) {
      window.dispatchEvent(new CustomEvent('nubia:toast', { detail: error.message || 'Could not import backup' }));
    }
  });

  document.querySelector('#delete-all-data').addEventListener('click', async () => {
    if (window.prompt('Type DELETE to remove all Nubia local data.') !== 'DELETE') return;
    const keys = await storage.list();
    for (const entry of keys) await storage.remove(entry.key);
    const projects = await storage.projects.list();
    for (const project of projects) await storage.projects.delete(project.id);
    window.location.reload();
  });

  if (await storage.get('providers.protection', 'session') === 'passphrase') {
    const unlockPassphrase = window.prompt('Enter the passphrase for your saved provider keys.');
    if (unlockPassphrase) {
      try { await keyVault.unlock(unlockPassphrase); } catch (_error) { window.dispatchEvent(new CustomEvent('nubia:toast', { detail: 'Could not unlock provider keys.' })); }
    }
  }
}

function updateWalletState(address, errorMessage) {
  const element = document.querySelector('#wallet-state');
  const button = document.querySelector('#connect-wallet');
  if (!element || !button) return;

  if (errorMessage) {
    element.className = 'wallet-state error';
    element.innerHTML = '<span class="status-dot"></span><span></span>';
    element.lastElementChild.textContent = errorMessage;
    return;
  }

  if (address) {
    element.className = 'wallet-state connected';
    element.innerHTML = '<span class="status-dot"></span><span></span>';
    element.lastElementChild.textContent = `${address.slice(0, 12)}…${address.slice(-6)} connected`;
    button.textContent = 'Reconnect wallet';
  } else {
    element.className = 'wallet-state';
    element.innerHTML = '<span class="status-dot"></span><span>Wallet not connected</span>';
  }
}

async function renderProviderList() {
  const list = document.querySelector('#provider-list');
  list.replaceChildren();
  const items = await providers.list();
  const active = await providers.getActive();

  if (!items.length) {
    const empty = document.createElement('p');
    empty.className = 'provider-empty';
    empty.textContent = 'No providers saved. Add Claude, ChatGPT, or Quavence.';
    list.appendChild(empty);
    return;
  }

  for (const providerItem of items) {
    const card = document.createElement('div');
    card.className = 'provider-card';

    const heading = document.createElement('div');
    heading.className = 'provider-card-heading';
    const title = document.createElement('strong');
    title.textContent = providerItem.label;
    heading.appendChild(title);

    if (active?.id === providerItem.id) {
      const pill = document.createElement('span');
      pill.className = 'status-pill passed';
      pill.textContent = 'Active';
      heading.appendChild(pill);
    }

    const meta = document.createElement('p');
    meta.textContent = `${providerItem.kind} · ${providerItem.modelId || 'Default model'} · ${providerItem.baseUrl || 'Default endpoint'}`;

    const key = await providers.getKey(providerItem.id);
    const keyRow = document.createElement('div');
    keyRow.className = 'provider-key-row';
    const keyText = document.createElement('code');
    keyText.textContent = key ? providers.maskKey(key) : 'No key saved';
    const revealButton = document.createElement('button');
    revealButton.type = 'button';
    revealButton.className = 'text-button';
    revealButton.textContent = 'Reveal';
    let revealTimer = null;
    revealButton.addEventListener('click', () => {
      if (!key) return;
      if (revealButton.textContent === 'Reveal') {
        keyText.textContent = key;
        revealButton.textContent = 'Hide';
        revealTimer = window.setTimeout(() => {
          keyText.textContent = providers.maskKey(key);
          revealButton.textContent = 'Reveal';
        }, 10000);
      } else {
        window.clearTimeout(revealTimer);
        keyText.textContent = providers.maskKey(key);
        revealButton.textContent = 'Reveal';
      }
    });
    keyRow.append(keyText, revealButton);

    const actions = document.createElement('div');
    actions.className = 'provider-actions';
    const activeButton = document.createElement('button');
    activeButton.type = 'button';
    activeButton.className = 'text-button';
    activeButton.textContent = active?.id === providerItem.id ? 'Default' : 'Make active';
    activeButton.addEventListener('click', async () => {
      await providers.setActive(providerItem.id);
      await renderProviderList();
    });

    const editButton = document.createElement('button');
    editButton.type = 'button';
    editButton.className = 'text-button';
    editButton.textContent = 'Edit';
    editButton.addEventListener('click', () => openProviderEditor(providerItem));

    const deleteButton = document.createElement('button');
    deleteButton.type = 'button';
    deleteButton.className = 'text-button danger';
    deleteButton.textContent = 'Delete';
    deleteButton.addEventListener('click', async () => {
      if (!window.confirm(`Delete provider “${providerItem.label}”?`)) return;
      await providers.deleteProvider(providerItem.id);
      await renderProviderList();
    });

    actions.append(activeButton, editButton, deleteButton);
    card.append(heading, meta, keyRow, actions);
    list.appendChild(card);
  }
}

function openProviderEditor(existing) {
  const modal = document.createElement('div');
  modal.className = 'wallet-confirm-backdrop';
  modal.innerHTML = `
    <div class="wallet-confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="provider-editor-title">
      <div class="eyebrow"><span></span> AI provider</div>
      <h2 id="provider-editor-title">${existing ? 'Edit provider' : 'Add provider'}</h2>
      <div class="provider-form">
        <label>Label<input id="provider-label" type="text" /></label>
        <label>Provider<select id="provider-kind"><option value="claude">Claude</option><option value="openai">ChatGPT</option><option value="quavence">Quavence</option></select></label>
        <label>Base URL<input id="provider-base-url" type="url" placeholder="Leave blank for the provider default" /></label>
        <label>Model ID<input id="provider-model" type="text" placeholder="Optional model ID" /></label>
        <label>API key<input id="provider-key" type="password" autocomplete="off" placeholder="Saved only for this browser/session" /></label>
        <label class="provider-session-choice"><input id="provider-session-key" type="checkbox" checked /><span>Keep key only for this browser session</span></label>
        <label class="provider-session-choice"><input id="provider-passphrase-key" type="checkbox" /><span>Protect this key with a passphrase (forgotten passphrases cannot be recovered)</span></label>
        <label id="provider-passphrase-field" hidden>Passphrase<input id="provider-passphrase" type="password" autocomplete="off" /></label>
      </div>
      <div class="wallet-confirm-actions"><button id="provider-cancel" class="button button-secondary" type="button">Cancel</button><button id="provider-save" class="button button-primary" type="button">Save provider</button></div>
    </div>`;
  document.body.appendChild(modal);

  modal.querySelector('#provider-label').value = existing?.label || '';
  modal.querySelector('#provider-kind').value = existing?.kind || 'openai';
  modal.querySelector('#provider-base-url').value = existing?.baseUrl || '';
  modal.querySelector('#provider-model').value = existing?.modelId || '';

  modal.querySelector('#provider-cancel').addEventListener('click', () => modal.remove());
  modal.querySelector('#provider-save').addEventListener('click', async () => {
    const label = modal.querySelector('#provider-label').value.trim();
    if (!label) {
      modal.querySelector('#provider-label').focus();
      return;
    }
    const saved = await providers.saveProvider({
      id: existing?.id,
      label,
      kind: modal.querySelector('#provider-kind').value,
      baseUrl: modal.querySelector('#provider-base-url').value.trim(),
      modelId: modal.querySelector('#provider-model').value.trim()
    });
    const apiKey = modal.querySelector('#provider-key').value;
    if (apiKey && modal.querySelector('#provider-passphrase-key').checked) {
      const passphrase = modal.querySelector('#provider-passphrase').value;
      if (!passphrase) {
        modal.querySelector('#provider-passphrase').focus();
        return;
      }
      await keyVault.enable(passphrase);
      await keyVault.saveEncryptedKey(saved.id, apiKey);
    } else if (apiKey) {
      await providers.setKey(saved.id, apiKey, modal.querySelector('#provider-session-key').checked ? 'session' : 'stored');
    }
    modal.remove();
    await renderProviderList();
    window.dispatchEvent(new CustomEvent('nubia:toast', { detail: 'Provider saved' }));
  });

  const passphraseCheckbox = modal.querySelector('#provider-passphrase-key');
  passphraseCheckbox.addEventListener('change', () => {
    modal.querySelector('#provider-passphrase-field').hidden = !passphraseCheckbox.checked;
    modal.querySelector('#provider-session-key').checked = !passphraseCheckbox.checked;
  });

  modal.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') modal.remove();
  });
  modal.querySelector('#provider-label').focus();
}

async function renderStorageStatus() {
  const status = document.querySelector('#storage-status');
  if (!status) return;
  const details = await storage.storageStatus();
  const lastBackup = await storage.get('backup.lastBackupAt', '');
  const used = details.usage ? `${(details.usage / 1024).toFixed(details.usage < 1024 * 1024 ? 1 : 0)} ${details.usage < 1024 * 1024 ? 'KB' : 'MB'}` : '0 KB';
  const quota = details.quota ? `${Math.max(1, Math.round(details.quota / 1024 / 1024))} MB` : 'Unknown';
  const protection = details.persisted ? 'Protected' : 'Browser may clear this data when space is low';
  const backupText = lastBackup ? `Last backup: ${new Date(lastBackup).toLocaleString()}` : 'Last backup: never';
  status.textContent = `${backupText} · ${used} used / ${quota} · ${protection}`;
}
