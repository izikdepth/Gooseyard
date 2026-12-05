import { openMainnetConfirmation } from '../ui/wallet-header.js';
import { getNetwork } from '../config/networks.js';
import { renderBrandLogo } from '../tab-guard.js';
import * as wallet from '../wallet.js';
import * as storage from '../storage.js';
import * as providers from '../providers.js?v=20261205-v12';
import * as backup from '../backup.js';
import * as keyVault from '../key-vault.js';

let saveTimer = null;
let saveFadeTimer = null;

function showSaveStatus(message = 'All changes saved') {
  const saveStatus = document.querySelector('#settings-save-status');
  if (!saveStatus) return;
  window.clearTimeout(saveTimer);
  window.clearTimeout(saveFadeTimer);
  saveStatus.className = 'settings-save-status visible';
  saveStatus.textContent = message;
  saveTimer = window.setTimeout(() => {
    saveStatus.classList.add('fading');
    saveFadeTimer = window.setTimeout(() => {
      saveStatus.textContent = '';
      saveStatus.className = 'settings-save-status';
    }, 300);
  }, 2500);
}

function showSaveError(message) {
  const saveStatus = document.querySelector('#settings-save-status');
  if (!saveStatus) return;
  window.clearTimeout(saveTimer);
  window.clearTimeout(saveFadeTimer);
  saveStatus.textContent = message || 'Could not save';
  saveStatus.className = 'settings-save-status error persistent';
}

export async function renderSettings(app) {
  let storedWallet = '';
  try {
    storedWallet = await storage.get('wallet.wasConnectedAddress', '');
  } catch (_error) {}
  const settings = {
    network: wallet.getState().selectedNetwork,
    wallet: storedWallet
  };

  app.innerHTML = `
    <main class="settings-page">
      <header class="settings-header">
        <a class="brand" href="#/app" aria-label="Back to Gooseyard workspace"><span class="brand-mark" aria-hidden="true">${renderBrandLogo()}</span><span>Gooseyard</span></a>
        <a class="settings-back-link" href="#/app" aria-label="Back to workspace">← Back to workspace</a>
      </header>
      <div class="settings-content">
        <div class="settings-heading">
          <div class="settings-heading-row"><h1>Settings</h1><span id="settings-save-status" class="settings-save-status" role="status"></span></div>
          <p>Configure your network, wallet, providers, and local data.</p>
        </div>
        <form id="settings-form" class="settings-form" novalidate>
          <section class="settings-section">
            <div><h2>Network</h2><p>Used for creating, testing, auditing, and deploying contracts.</p></div>
            <div class="field-stack">
              <div id="network-control" class="network-segmented" role="radiogroup" aria-label="Active network">
                <button class="network-segment" type="button" role="radio" data-network="testnet" aria-checked="true">Testnet (Onyx)</button>
                <button class="network-segment" type="button" role="radio" data-network="mainnet" aria-checked="false">Mainnet</button>
              </div>
              <small class="field-note">Mainnet uses real funds and is never selected automatically.</small>
            </div>
          </section>

          <section class="settings-section">
            <div><h2>Adena wallet</h2><p>Browser wallet for Gno signing.</p></div>
            <div class="field-stack"><div id="wallet-state" class="wallet-state"><span class="status-dot"></span><span>Checking Adena...</span></div><div id="wallet-controls" class="wallet-settings-controls"></div></div>
          </section>

          <section class="settings-section">
            <div><h2>AI providers</h2><p>Add provider endpoints, models, and session-safe API keys.</p></div>
            <div class="field-stack">
              <div id="provider-list" class="provider-list"></div>
              <button id="add-provider" class="button button-secondary" type="button">Add provider</button>
            </div>
          </section>

          <section class="settings-section data-settings-section">
            <div><h2>Data and storage</h2><p>Everything stays in this browser. Clearing site data or using private windows can remove it.</p></div>
            <div class="field-stack">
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
            </div>
          </section>
        </form>
      </div>
    </main>
  `;

  function markSaving() {
    showSaveStatus();
  }
  function markSaveError(message) {
    showSaveError(message);
  }

  const networkButtons = [...document.querySelectorAll('.network-segment')];
  function renderNetworkControl(key) {
    networkButtons.forEach((button) => {
      const active = button.dataset.network === key;
      button.classList.toggle('active', active);
      button.classList.toggle('mainnet', button.dataset.network === 'mainnet');
      button.setAttribute('aria-checked', String(active));
    });
  }
  renderNetworkControl(wallet.getState().selectedNetwork);

  networkButtons.forEach((button) => {
    button.addEventListener('click', async () => {
      const next = button.dataset.network;
      if (next === wallet.getState().selectedNetwork) return;
      const applyNetwork = async () => {
        markSaving();
        const result = await wallet.switchNetwork(next);
        if (!result.ok) {
          renderNetworkControl(wallet.getState().selectedNetwork);
          markSaveError(result.error);
          return;
        }
        settings.network = next;
        renderNetworkControl(next);
        markSaving();
      };
      if (next === 'mainnet') openMainnetConfirmation(applyNetwork);
      else await applyNetwork();
    });
  });

  try {
    updateWalletState(wallet.getState().address || settings.wallet);
  } catch (_error) {}
  document.querySelector('#connect-wallet')?.addEventListener('click', connectWalletFromSettings);

  wallet.subscribe((state) => {
    renderNetworkControl(state.selectedNetwork);
    updateWalletState(state.address);
  });

  const handleOpenAddProvider = () => {
    try {
      openProviderEditor(undefined, () => renderProviderList());
    } catch (error) {
      window.dispatchEvent(new CustomEvent('gooseyard:toast', { detail: error?.message || 'Could not open provider editor.' }));
    }
  };
  const addProviderBtn = document.querySelector('#add-provider');
  addProviderBtn?.addEventListener('click', handleOpenAddProvider);
  app.querySelector('.settings-page')?.addEventListener('click', (event) => {
    if (event.target.closest?.('#add-provider') && event.currentTarget.querySelector('#add-provider') !== addProviderBtn) {
      handleOpenAddProvider();
    }
  });
  await renderProviderList().catch((error) => {
    markSaveError(error?.message || 'Could not load saved providers.');
  });

  const includeKeys = document.querySelector('#include-api-keys');
  const exportButton = document.querySelector('#export-data');
  const keyWarning = document.querySelector('#key-export-warning');
  includeKeys.addEventListener('change', () => {
    const checked = includeKeys.checked;
    exportButton.textContent = checked ? 'Export with API keys' : 'Export';
    keyWarning.hidden = !checked;
  });

  document.querySelector('#export-data').addEventListener('click', async () => {
    try {
      const backupData = await backup.createBackup(includeKeys.checked);
      backup.downloadBackup(backupData);
      await storage.set('backup.lastBackupAt', new Date().toISOString());
      await renderStorageStatus();
      window.dispatchEvent(new CustomEvent('gooseyard:toast', { detail: 'Backup exported' }));
    } catch (error) { markSaveError(error.message || 'Could not export data'); }
  });

  document.querySelector('#import-data').addEventListener('click', () => document.querySelector('#import-file').click());
  document.querySelector('#import-file').addEventListener('change', async (event) => {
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
    } catch (error) { markSaveError(error.message || 'Could not import data'); }
  });

  async function afterImport() {
    await renderProviderList();
    await renderStorageStatus();
    window.dispatchEvent(new CustomEvent('gooseyard:toast', { detail: 'Backup imported' }));
  }

  document.querySelector('#remove-all-keys').addEventListener('click', () => {
    openConfirmation({
      title: 'Remove all saved API keys?',
      text: 'Remove API keys from every provider. Provider settings will remain.',
      confirmText: 'Remove keys',
      danger: true,
      onConfirm: async () => {
        await providers.removeAllKeys();
        await renderProviderList();
        await renderStorageStatus();
        window.dispatchEvent(new CustomEvent('gooseyard:toast', { detail: 'All saved API keys removed' }));
      }
    });
  });

  document.querySelector('#delete-all-data').addEventListener('click', () => {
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

  await renderStorageStatus();


  if (await storage.get('providers.protection', 'session') === 'passphrase') {
    openTextConfirmation({
      title: 'Unlock saved provider keys',
      text: 'Enter the passphrase for your saved provider keys.',
      placeholder: 'Passphrase',
      password: true,
      confirmText: 'Unlock',
      onConfirm: async (value) => {
        if (value) {
          try {
            await keyVault.unlock(value);
            await renderProviderList();
            showSaveStatus('Provider keys unlocked');
          }
          catch (_error) { markSaveError('Could not unlock provider keys.'); }
        }
      }
    });
  }

  async function connectWalletFromSettings() {
    try {
      const result = await wallet.connect();
      if (!result.ok) throw new Error(result.error);
      settings.wallet = result.address;
      await storage.set('wallet.wasConnectedAddress', result.address);
      updateWalletState(result.address);
    } catch (error) {
      updateWalletState('', error.message);
    }
  }
}

function getWalletNetworkKey(chainId) {
  if (chainId === 'gnoland-1') return 'mainnet';
  if (chainId === 'onyx-1') return 'testnet';
  return wallet.getState().selectedNetwork;
}

function updateWalletState(address, errorMessage) {
  const element = document.querySelector('#wallet-state');
  const controls = document.querySelector('#wallet-controls');
  if (!element || !controls) return;
  controls.replaceChildren();

  const state = wallet.getState();
  if (errorMessage) {
    element.className = 'wallet-state error';
    element.innerHTML = '<span class="status-dot"></span><span></span>';
    element.lastElementChild.textContent = errorMessage;
  } else if (address || state.connected) {
    const walletAddress = state.address || address;
    const truncated = walletAddress.length > 18
      ? `${walletAddress.slice(0, 12)}…${walletAddress.slice(-6)}`
      : walletAddress;
    element.className = 'wallet-state connected';
    element.innerHTML = '<span class="status-dot"></span><span></span>';
    element.lastElementChild.textContent = `${truncated} - ${getNetwork(getWalletNetworkKey(state.walletChainId)).label}`;

    const disconnect = document.createElement('button');
    disconnect.type = 'button';
    disconnect.className = 'button button-ghost button-small';
    disconnect.textContent = 'Disconnect';
    disconnect.addEventListener('click', async () => {
      await wallet.disconnect();
      updateWalletState('', '');
      window.dispatchEvent(new CustomEvent('gooseyard:toast', { detail: 'Disconnected from Gooseyard' }));
    });
    controls.appendChild(disconnect);

    const selected = getNetwork(state.selectedNetwork);
    if (state.walletChainId && state.walletChainId !== selected.chainId) {
      const warning = document.createElement('div');
      warning.className = 'network-mismatch';
      const warningText = document.createElement('span');
      warningText.textContent = 'Wallet network does not match the selected network.';
      const switchWallet = document.createElement('button');
      switchWallet.type = 'button';
      switchWallet.className = 'button button-warning button-small';
      switchWallet.textContent = 'Switch wallet network';
      switchWallet.addEventListener('click', () => {
        if (state.selectedNetwork === 'mainnet') {
          openMainnetConfirmation(() => wallet.switchNetwork('mainnet'));
        } else {
          wallet.switchNetwork('testnet');
        }
      });
      warning.append(warningText, switchWallet);
      controls.appendChild(warning);
    }
  } else {
    element.className = 'wallet-state';
    element.innerHTML = '<span class="status-dot"></span><span>Wallet not connected</span>';
    const connect = document.createElement('button');
    connect.type = 'button';
    connect.id = 'connect-wallet';
    connect.className = 'button button-secondary';
    connect.textContent = 'Connect wallet';
    connect.addEventListener('click', async () => {
      try {
        const result = await wallet.connect();
        if (!result.ok) throw new Error(result.error);
        await storage.set('wallet.wasConnectedAddress', result.address);
        updateWalletState(result.address);
      } catch (error) { updateWalletState('', error.message); }
    });
    controls.appendChild(connect);
  }
}

async function renderProviderList() {
  const list = document.querySelector('#provider-list');
  if (!list) return;
  list.replaceChildren();
  const items = await providers.list();
  const active = await providers.getActive();

  if (!items.length) {
    const empty = document.createElement('div');
    empty.className = 'provider-empty';
    const chips = Object.entries(PROVIDER_PRESETS)
      .map(([kind, meta]) => `<button type="button" class="button button-secondary preset-chip" data-preset="${kind}">${meta.label}</button>`)
      .join('');
    empty.innerHTML = `<p>No providers saved.</p><div class="provider-presets" aria-label="Provider presets">${chips}</div>`;
    list.appendChild(empty);
    empty.querySelectorAll('[data-preset]').forEach((chip) => chip.addEventListener('click', () => {
      const presetKey = chip.dataset.preset;
      const preset = PROVIDER_PRESETS[presetKey];
      openProviderEditor({
        kind: presetKey,
        label: preset?.label || presetKey
      }, renderProviderList);
    }));
  }

  for (const providerItem of items) {
    const key = await providers.getKey(providerItem.id);
    const card = document.createElement('div');
    card.className = 'provider-card';

    const heading = document.createElement('div');
    heading.className = 'provider-card-heading';
    const name = document.createElement('strong');
    name.textContent = providerItem.label || providerItem.kind || hostName(providerItem.baseUrl) || 'Provider';
    heading.appendChild(name);
    if (active?.id === providerItem.id) {
      const badge = document.createElement('span');
      badge.className = 'provider-default-badge';
      badge.textContent = 'Default';
      heading.appendChild(badge);
    }

    const meta = document.createElement('div');
    meta.className = 'provider-meta';
    const model = document.createElement('span');
    model.textContent = `Model: ${providerItem.modelId || 'Default'}`;
    const host = document.createElement('span');
    host.textContent = hostName(providerItem.baseUrl);
    meta.append(model, host);

    const keyRow = document.createElement('div');
    keyRow.className = 'provider-key-row';
    const keyText = document.createElement('code');
    keyText.textContent = key
      ? providers.maskKey(key)
      : providers.isKeyOptionalProvider(providerItem.kind)
        ? 'Local runtime (no key required)'
        : 'No key saved';
    const eye = document.createElement('button');
    eye.type = 'button';
    eye.className = 'provider-key-eye icon-button';
    eye.setAttribute('aria-label', 'Reveal API key for 10 seconds');
    eye.setAttribute('title', 'Reveal for 10 seconds');
    eye.textContent = '◉';
    eye.disabled = !key;
    let revealTimer = null;
    eye.addEventListener('click', () => {
      window.clearTimeout(revealTimer);
      keyText.textContent = key;
      eye.setAttribute('aria-label', 'Hide API key');
      revealTimer = window.setTimeout(() => {
        keyText.textContent = providers.maskKey(key);
        eye.setAttribute('aria-label', 'Reveal API key for 10 seconds');
      }, 10000);
    });
    keyRow.append(keyText, eye);

    const menuWrap = document.createElement('div');
    menuWrap.className = 'provider-menu-wrap';
    const menuButton = document.createElement('button');
    menuButton.type = 'button';
    menuButton.className = 'icon-button provider-menu-button';
    menuButton.setAttribute('aria-label', `Actions for ${name.textContent}`);
    menuButton.setAttribute('aria-haspopup', 'menu');
    menuButton.setAttribute('aria-expanded', 'false');
    menuButton.textContent = '•••';

    const menu = document.createElement('div');
    menu.className = 'provider-menu';
    menu.setAttribute('role', 'menu');
    menu.hidden = true;
    if (active?.id !== providerItem.id) {
      const makeDefault = document.createElement('button');
      makeDefault.type = 'button';
      makeDefault.setAttribute('role', 'menuitem');
      makeDefault.textContent = 'Make default';
      makeDefault.addEventListener('click', async () => { menu.hidden = true; await providers.setActive(providerItem.id); await renderProviderList(); });
      menu.appendChild(makeDefault);
    }
    const edit = document.createElement('button');
    edit.type = 'button'; edit.setAttribute('role', 'menuitem'); edit.textContent = 'Edit';
    edit.addEventListener('click', () => { menu.hidden = true; openProviderEditor(providerItem, renderProviderList); });
    const del = document.createElement('button');
    del.type = 'button'; del.setAttribute('role', 'menuitem'); del.className = 'danger'; del.textContent = 'Delete';
    del.addEventListener('click', () => { menu.hidden = true; openConfirmation({ title: 'Delete provider?', text: `Delete “${name.textContent}”?`, confirmText: 'Delete', danger: true, onConfirm: async () => { await providers.deleteProvider(providerItem.id); await renderProviderList(); await renderStorageStatus(); } }); });
    menu.append(edit, del);

    menuButton.addEventListener('click', () => {
      const opening = menu.hidden;
      closeProviderMenus();
      menu.hidden = !opening;
      menuButton.setAttribute('aria-expanded', String(opening));
      if (opening) menu.querySelector('button')?.focus();
    });
    menuWrap.append(menuButton, menu);

    card.append(heading, meta, keyRow, menuWrap);
    list.appendChild(card);
  }
}

function hostName(url) {
  if (!url) return 'Provider default';
  try { return new URL(url).host; } catch (_error) { return String(url).replace(/^https?:\/\//, '').split('/')[0]; }
}

function closeProviderMenus() {
  document.querySelectorAll('.provider-menu').forEach((menu) => menu.hidden = true);
  document.querySelectorAll('.provider-menu-button').forEach((button) => button.setAttribute('aria-expanded', 'false'));
}

document.addEventListener('keydown', (event) => { if (event.key === 'Escape') closeProviderMenus(); });

// Provider presets: fixed endpoints plus a default model (prefilled in the
// Advanced section, where the model can be overridden per provider).
const FALLBACK_PRESETS = Object.freeze({
  ollama: { baseUrl: 'http://localhost:11434', model: 'qwen2.5-coder:7b', label: 'Ollama (Local · Free)', keyOptional: true },
  gemini: { baseUrl: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-2.5-flash', label: 'Gemini (Google AI)', keyOptional: false },
  groq: { baseUrl: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile', label: 'Groq', keyOptional: false },
  openrouter: { baseUrl: 'https://openrouter.ai/api/v1', model: 'openrouter/free', label: 'OpenRouter', keyOptional: false },
  deepseek: { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', label: 'DeepSeek', keyOptional: false },
  quavence: { baseUrl: 'https://quavence.com/v1', model: 'qwen/qwen3-vl-8b', label: 'Quavence', keyOptional: false },
  openai: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-6.2-sol', label: 'ChatGPT (OpenAI)', keyOptional: false },
  claude: { baseUrl: 'https://api.anthropic.com', model: 'claude-sonnet-5-5', label: 'Claude (Anthropic)', keyOptional: false },
});
const PROVIDER_PRESETS = providers.PROVIDER_PRESETS || FALLBACK_PRESETS;

function openProviderEditor(existing, onSave) {
  document.querySelectorAll('dialog.settings-dialog').forEach((stale) => stale.remove());
  const optionsHtml = Object.entries(PROVIDER_PRESETS)
    .map(([kind, meta]) => `<option value="${kind}">${meta.label}</option>`)
    .join('');
  const isEditing = Boolean(existing?.id);
  const modal = document.createElement('dialog');
  modal.className = 'settings-dialog settings-confirm-dialog';
  modal.setAttribute('aria-labelledby', 'provider-editor-title');
  modal.setAttribute('closedby', 'any');
  modal.innerHTML = `
    <h1 id="provider-editor-title">${isEditing ? 'Edit provider' : 'Add provider'}</h1>
    <form id="provider-editor-form" class="provider-form" method="dialog" novalidate>
      <div class="provider-field">
        <label for="provider-label">Label <span aria-hidden="true">*</span></label>
        <input id="provider-label" name="label" type="text" required autocomplete="off" aria-invalid="false" data-error="provider-label-error" />
        <span id="provider-label-error" class="provider-field-error" hidden>Please enter a label for this provider.</span>
      </div>
      <div class="provider-field">
        <label for="provider-kind">Provider</label>
        <select id="provider-kind" name="kind">${optionsHtml}</select>
      </div>
      <details class="provider-advanced">
        <summary>Advanced</summary>
        <div class="provider-field">
          <label for="provider-endpoint">Endpoint</label>
          <input id="provider-endpoint" name="endpoint" type="url" readonly />
        </div>
        <div class="provider-field">
          <label for="provider-model">Model</label>
          <input id="provider-model" name="model" type="text" placeholder="Provider default" autocomplete="off" autocorrect="off" autocapitalize="none" spellcheck="false" />
        </div>
      </details>
      <div class="provider-field">
        <label for="provider-key">API key</label>
        <input id="provider-key" name="apiKey" type="password" autocomplete="off" />
        <small id="provider-key-note" class="provider-key-note"></small>
      </div>
      <label class="provider-session-choice" for="provider-default-choice"><input id="provider-default-choice" name="makeDefault" type="checkbox" ${isEditing ? '' : 'checked'} /><span>Make this my default provider</span></label>
      <label class="provider-session-choice" for="provider-session-key"><input id="provider-session-key" name="sessionOnly" type="checkbox" checked /><span>Keep key only for this browser session</span></label>
      <label class="provider-session-choice" for="provider-passphrase-key"><input id="provider-passphrase-key" name="usePassphrase" type="checkbox" /><span>Protect this key with a passphrase</span></label>
      <div id="provider-passphrase-field" class="provider-field" hidden>
        <label for="provider-passphrase">Passphrase <span aria-hidden="true">*</span></label>
        <input id="provider-passphrase" name="passphrase" type="password" autocomplete="new-password" aria-invalid="false" data-error="provider-passphrase-error" />
        <span id="provider-passphrase-error" class="provider-field-error" hidden>Enter a passphrase to protect this key.</span>
      </div>
      <div id="provider-editor-error" class="provider-form-error" role="alert" hidden></div>
      <div class="wallet-confirm-actions">
        <button id="provider-cancel" class="button button-secondary" type="button">Cancel</button>
        <button id="provider-save" class="button button-primary" type="submit">Save provider</button>
      </div>
    </form>`;
  document.body.appendChild(modal);

  const form = modal.querySelector('#provider-editor-form');
  const labelInput = modal.querySelector('#provider-label');
  const kindSelect = modal.querySelector('#provider-kind');
  const endpointInput = modal.querySelector('#provider-endpoint');
  const modelInput = modal.querySelector('#provider-model');
  const keyInput = modal.querySelector('#provider-key');
  const keyNote = modal.querySelector('#provider-key-note');
  const defaultCheckbox = modal.querySelector('#provider-default-choice');
  const sessionCheckbox = modal.querySelector('#provider-session-key');
  const passphraseCheckbox = modal.querySelector('#provider-passphrase-key');
  const passphraseField = modal.querySelector('#provider-passphrase-field');
  const passphraseInput = modal.querySelector('#provider-passphrase');
  const formError = modal.querySelector('#provider-editor-error');
  const saveButton = modal.querySelector('#provider-save');
  let labelDirty = isEditing && Boolean(existing?.label?.trim());

  const showFieldError = (input, customText) => {
    const errId = input.dataset.error;
    const errEl = errId ? modal.querySelector(`#${errId}`) : null;
    if (errEl) {
      if (customText) errEl.textContent = customText;
      errEl.hidden = false;
    }
    input.setAttribute('aria-invalid', 'true');
    if (errId) input.setAttribute('aria-describedby', errId);
  };

  const clearFieldError = (input) => {
    const errId = input.dataset.error;
    const errEl = errId ? modal.querySelector(`#${errId}`) : null;
    if (errEl) errEl.hidden = true;
    input.setAttribute('aria-invalid', 'false');
    input.removeAttribute('aria-describedby');
  };

  function renderProviderDetails() {
    const preset = PROVIDER_PRESETS[kindSelect.value];
    endpointInput.value = preset?.baseUrl || '';
    endpointInput.readOnly = Boolean(preset);
    labelInput.placeholder = preset?.label || 'e.g. Ollama (Local)';
    if (!labelDirty) {
      labelInput.value = preset?.label || '';
      clearFieldError(labelInput);
    }
    const savedModel = existing?.kind === kindSelect.value ? existing?.modelId : '';
    modelInput.value = savedModel || preset?.model || '';
    if (preset?.keyOptional) {
      keyInput.placeholder = 'Optional (local runtime)';
      keyNote.textContent = `Runs locally against ${preset.label} (${preset.baseUrl}). No API key is required.`;
    } else {
      keyInput.placeholder = isEditing ? 'Leave blank to keep existing key' : 'Paste API key (optional until generating)';
      keyNote.textContent = preset
        ? `Your key is sent through the Gooseyard backend to ${preset.label} for each request and isn't stored on the server.`
        : '';
    }
  }

  labelInput.addEventListener('input', () => {
    labelDirty = labelInput.value.trim().length > 0;
    if (labelInput.value.trim()) clearFieldError(labelInput);
    formError.hidden = true;
  });
  passphraseInput.addEventListener('input', () => {
    if (passphraseInput.value) clearFieldError(passphraseInput);
    formError.hidden = true;
  });
  kindSelect.addEventListener('change', () => {
    formError.hidden = true;
    renderProviderDetails();
  });

  const initialKind = existing?.kind && PROVIDER_PRESETS[existing.kind] ? existing.kind : 'ollama';
  kindSelect.value = initialKind;
  if (existing?.label) labelInput.value = existing.label;
  renderProviderDetails();

  modal.querySelector('#provider-cancel').addEventListener('click', () => {
    if (typeof modal.close === 'function' && modal.open) modal.close('cancel');
    else { modal.removeAttribute('open'); modal.remove(); }
  });
  const onRouteChange = () => {
    if (typeof modal.close === 'function' && modal.open) modal.close('cancel');
    else modal.remove();
  };
  window.addEventListener('hashchange', onRouteChange);
  modal.addEventListener('close', () => {
    modal.returnValue = '';
    window.removeEventListener('hashchange', onRouteChange);
    modal.remove();
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    formError.hidden = true;
    clearFieldError(labelInput);
    clearFieldError(passphraseInput);

    const preset = PROVIDER_PRESETS[kindSelect.value];
    const label = labelInput.value.trim();
    if (!label) {
      showFieldError(labelInput, 'Please enter a label for this provider.');
      labelInput.focus();
      return;
    }

    const apiKey = keyInput.value.trim();
    const usePassphrase = Boolean(apiKey && passphraseCheckbox.checked);
    const passphrase = passphraseInput.value;
    if (usePassphrase) {
      if (!passphrase) {
        showFieldError(passphraseInput, 'Enter a passphrase to protect this key.');
        passphraseInput.focus();
        return;
      }
      if (!globalThis.crypto?.subtle) {
        showFieldError(passphraseInput, 'Passphrase encryption requires HTTPS or localhost.');
        passphraseInput.focus();
        return;
      }
    }

    saveButton.disabled = true;
    try {
      const saved = await providers.saveProvider({
        id: existing?.id,
        label,
        kind: kindSelect.value,
        baseUrl: preset?.baseUrl || '',
        modelId: modelInput.value.trim() || preset?.model || ''
      });
      if (defaultCheckbox?.checked) {
        await providers.setActive(saved.id);
      }
      if (usePassphrase) {
        await providers.setKeyMode('passphrase');
        await keyVault.enable(passphrase);
        await keyVault.saveEncryptedKey(saved.id, apiKey);
      } else if (apiKey) {
        await providers.setKeyMode('session');
        await storage.set('providers.protection', 'session');
        await providers.setKey(saved.id, apiKey, sessionCheckbox.checked ? 'session' : 'stored');
      }
      if (typeof modal.close === 'function' && modal.open) modal.close('saved');
      else {
        modal.removeAttribute('open');
        modal.remove();
      }
      if (onSave) await onSave();
      else await renderProviderList();
      await renderStorageStatus();
      showSaveStatus();
      window.dispatchEvent(new CustomEvent('gooseyard:toast', { detail: 'Provider saved' }));
    } catch (error) {
      formError.textContent = error.message || 'Could not save provider';
      formError.hidden = false;
      window.dispatchEvent(new CustomEvent('gooseyard:toast', { detail: formError.textContent }));
    } finally {
      saveButton.disabled = false;
    }
  });

  passphraseCheckbox.addEventListener('change', () => {
    passphraseField.hidden = !passphraseCheckbox.checked;
    sessionCheckbox.checked = !passphraseCheckbox.checked;
    if (!passphraseCheckbox.checked) clearFieldError(passphraseInput);
  });
  sessionCheckbox.addEventListener('change', () => {
    if (sessionCheckbox.checked) {
      passphraseCheckbox.checked = false;
      passphraseField.hidden = true;
      clearFieldError(passphraseInput);
    }
  });

  try {
    if (typeof modal.showModal === 'function') modal.showModal();
    else modal.setAttribute('open', '');
  } catch (_error) {
    modal.setAttribute('open', '');
  }
  if (isEditing) labelInput.focus();
  else kindSelect.focus();
}

function openConfirmation(options) {
  const modal = document.createElement('div');
  modal.className = 'settings-confirm-backdrop';
  modal.innerHTML = `<div class="settings-confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="settings-confirm-title"><h2 id="settings-confirm-title"></h2><p></p><div class="wallet-confirm-actions"><button class="button button-secondary cancel-confirm" type="button">${options.cancelText || 'Cancel'}</button><button class="button ${options.danger ? 'button-danger' : 'button-primary'} confirm-action" type="button">${options.confirmText || 'Confirm'}</button></div></div>`;
  modal.querySelector('#settings-confirm-title').textContent = options.title;
  modal.querySelector('p').textContent = options.text;
  document.body.appendChild(modal);
  modal.querySelector('.cancel-confirm').addEventListener('click', async () => { modal.remove(); await options.onCancel?.(); });
  modal.querySelector('.confirm-action').addEventListener('click', async () => { modal.remove(); await options.onConfirm?.(); });
  modal.addEventListener('pointerdown', (event) => { if (event.target === modal) modal.remove(); });
  modal.addEventListener('keydown', (event) => { if (event.key === 'Escape') modal.remove(); });
  modal.querySelector('.cancel-confirm').focus();
}

function openTextConfirmation(options) {
  const modal = document.createElement('div');
  modal.className = 'settings-confirm-backdrop';
  modal.innerHTML = `<div class="settings-confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="settings-text-title"><h2 id="settings-text-title"></h2><p></p><label class="settings-confirm-input"><span>${options.placeholder || 'Confirmation'}</span><input type="${options.password ? 'password' : 'text'}" autocomplete="off" /></label><div class="wallet-confirm-actions"><button class="button button-secondary cancel-confirm" type="button">Cancel</button><button class="button button-danger confirm-action" type="button">${options.confirmText || 'Delete'}</button></div></div>`;
  modal.querySelector('#settings-text-title').textContent = options.title;
  modal.querySelector('p').textContent = options.text;
  const input = modal.querySelector('input');
  const confirm = modal.querySelector('.confirm-action');
  const deleteType = options.title.includes('Delete all');
  if (deleteType) input.placeholder = 'DELETE';
  confirm.disabled = deleteType;
  input.addEventListener('input', () => { confirm.disabled = deleteType ? input.value !== 'DELETE' : !input.value.trim(); });
  document.body.appendChild(modal);
  modal.querySelector('.cancel-confirm').addEventListener('click', () => modal.remove());
  confirm.addEventListener('click', async () => { const value = input.value; modal.remove(); await options.onConfirm?.(value); });
  modal.addEventListener('keydown', (event) => { if (event.key === 'Escape') modal.remove(); });
  input.focus();
}

async function renderStorageStatus() {
  const status = document.querySelector('#storage-status');
  const details = document.querySelector('#storage-details');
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
    document.querySelector('#storage-backup-line').textContent = `${backupText} · ${projectCount} · ${providerCount}`;
    document.querySelector('#storage-used-label').textContent = usedText;

    const meterRow = document.querySelector('.storage-meter-row');
    const meter = document.querySelector('.storage-meter');
    if (quota > 0 && used / quota > 0.5) {
      const percent = Math.min(100, Math.round((used / quota) * 100));
      const quotaText = quota >= 1024 * 1024
        ? `${Math.max(1, Math.round(quota / 1024 / 1024))} MB quota`
        : `${Math.max(1, Math.round(quota / 1024))} KB quota`;
      meterRow.querySelector('#storage-quota-label').textContent = quotaText;
      meterRow.hidden = false;
      meter.hidden = false;
      meter.setAttribute('aria-valuenow', String(percent));
      document.querySelector('#storage-meter-fill').style.width = `${percent}%`;
    } else {
      meterRow.hidden = true;
      meter.hidden = true;
    }



    const protection = document.querySelector('#storage-protection');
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
    details.hidden = false;
  } catch (_error) {
    status.textContent = "Storage information isn't available in this browser";
    details.hidden = true;
  }
}
