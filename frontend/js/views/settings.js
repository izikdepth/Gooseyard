import { checkBackend } from '../api.js';
import { getNetwork } from '../config/networks.js';
import * as wallet from '../wallet.js';
import * as storage from '../storage.js';

export async function renderSettings(app) {
  const settings = {
    network: await storage.get('settings.network', 'testnet'),
    wallet: await storage.get('wallet.wasConnectedAddress', '')
  };

  app.innerHTML = `
    <main class="settings-page">
      <header class="settings-header">
        <a class="brand" href="#/app" aria-label="Back to workspace"><span class="brand-mark" aria-hidden="true">N</span><span>Nubai</span></a>
        <a class="text-button" href="#/app">← Back to workspace</a>
      </header>
      <div class="settings-content">
        <div class="settings-heading"><div class="eyebrow"><span></span> Workspace configuration</div><h1>Settings</h1><p>Configure the network and wallet used by Nubai.</p></div>
        <form id="settings-form" class="settings-form">
          <section class="settings-section"><div><h2>Backend</h2><p>Backend connection status.</p></div><div class="field-stack"><div id="connection-state" class="connection-state">Checking connection…</div></div></section>
          <section class="settings-section"><div><h2>Network</h2><p>Used for creating, testing, auditing, and deploying contracts.</p></div><div class="field-stack"><label for="network">Active network</label><select id="network" name="network"><option value="testnet">Testnet (Onyx)</option><option value="mainnet">Mainnet</option></select><small class="field-note">Mainnet uses real funds and is never selected automatically.</small></div></section>
          <section class="settings-section"><div><h2>Adena wallet</h2><p>Browser wallet for Gno signing.</p></div><div class="field-stack"><div id="wallet-state" class="wallet-state"><span class="status-dot"></span><span>Checking Adena…</span></div><button id="connect-wallet" class="button button-secondary" type="button">Connect wallet</button></div></section>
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
      window.dispatchEvent(new CustomEvent('nubai:toast', { detail: 'Unsupported network.' }));
      return;
    }

    const result = await wallet.switchNetwork(networkKey);
    if (!result.ok) {
      document.querySelector('#network').value = wallet.getState().selectedNetwork;
      window.dispatchEvent(new CustomEvent('nubai:toast', { detail: result.error }));
      return;
    }

    settings.network = networkKey;
    await storage.set('settings.network', networkKey);
    window.dispatchEvent(new CustomEvent('nubai:toast', { detail: `Network changed to ${getNetwork(networkKey).label}` }));
  });

  wallet.subscribe((state) => {
    document.querySelector('#network').value = state.selectedNetwork;
    if (state.connected && state.address) updateWalletState(state.address);
    else if (state.status === 'disconnected') updateWalletState('', 'Disconnected from Nubai');
  });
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
