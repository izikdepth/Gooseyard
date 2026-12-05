import * as wallet from '../wallet.js';
import { getAddressExplorerUrl, getNetwork } from '../config/networks.js';

let dropdown = null;
let activeConfirm = null;

function toast(message) {
  window.dispatchEvent(new CustomEvent('gooseyard:toast', { detail: message }));
}

function truncateAddress(address) {
  if (!address) return '';
  return address.length > 12 ? `${address.slice(0, 7)}…${address.slice(-5)}` : address;
}

export function mountWalletHeader(container) {
  container.innerHTML = `
    <button id="wallet-network-pill" class="wallet-network-pill" type="button" aria-haspopup="menu" aria-expanded="false"></button>
    <button id="wallet-main-button" class="wallet-main-button" type="button"></button>
  `;

  const networkButton = container.querySelector('#wallet-network-pill');
  const mainButton = container.querySelector('#wallet-main-button');

  networkButton.addEventListener('click', () => {
    const state = wallet.getState();
    const next = state.selectedNetwork === 'testnet' ? 'mainnet' : 'testnet';
    if (next === 'mainnet') {
      openMainnetConfirmation(() => switchNetwork(next));
    } else {
      switchNetwork(next);
    }
  });

  mainButton.addEventListener('click', async () => {
    const state = wallet.getState();
    if (state.connected) {
      openWalletDropdown(mainButton);
      return;
    }
    if (!state.installed) {
      window.open('https://adena.app/', '_blank', 'noopener,noreferrer');
      return;
    }
    mainButton.disabled = true;
    const result = await wallet.connect();
    mainButton.disabled = false;
    if (!result.ok) toast(result.error);
  });

  wallet.subscribe((state) => renderWalletHeader(container, state));
  wallet.detect();
}

export async function switchNetwork(key) {
  const result = await wallet.switchNetwork(key);
  if (result.ok) toast(`Network switched to ${getNetwork(key).label}`);
  else toast(result.error);
}

function renderWalletHeader(container, state) {
  const networkButton = container.querySelector('#wallet-network-pill');
  const mainButton = container.querySelector('#wallet-main-button');
  if (!networkButton || !mainButton) return;

  const network = getNetwork(state.selectedNetwork);
  networkButton.className = `wallet-network-pill ${state.selectedNetwork}`;
  networkButton.textContent = '';
  const dot = document.createElement('span');
  dot.className = 'wallet-network-dot';
  const label = document.createElement('span');
  label.textContent = network.label;
  networkButton.append(dot, label);
  networkButton.setAttribute('aria-label', `Current network: ${network.label}. Change network`);

  if (!state.installed) {
    mainButton.disabled = false;
    mainButton.className = 'wallet-main-button';
    mainButton.textContent = 'Install Adena';
    mainButton.title = 'Adena is not installed. Open the official Adena website.';
  } else if (state.status === 'connecting') {
    mainButton.disabled = true;
    mainButton.className = 'wallet-main-button connecting';
    mainButton.innerHTML = '<span class="wallet-spinner" aria-hidden="true"></span><span>Check Adena popup…</span>';
  } else if (state.connected) {
    mainButton.disabled = false;
    mainButton.className = 'wallet-main-button connected';
    mainButton.textContent = '';
    const dotConnected = document.createElement('span');
    dotConnected.className = 'wallet_account_dot';
    const address = document.createElement('span');
    address.textContent = truncateAddress(state.address);
    mainButton.append(dotConnected, address);
    mainButton.setAttribute('aria-haspopup', 'menu');
    mainButton.setAttribute('aria-expanded', dropdown ? 'true' : 'false');
  } else {
    mainButton.disabled = false;
    mainButton.className = 'wallet-main-button';
    mainButton.textContent = 'Connect Adena';
    mainButton.title = state.error || 'Connect your Adena wallet';
  }

  updateMainnetBanner(state.selectedNetwork);
}

function updateMainnetBanner(selectedNetwork) {
  let banner = document.querySelector('#mainnet-banner');
  if (selectedNetwork !== 'mainnet') {
    banner?.remove();
    return;
  }
  if (banner) return;
  banner = document.createElement('div');
  banner.id = 'mainnet-banner';
  banner.className = 'mainnet-banner';
  banner.textContent = 'You are on Mainnet. Transactions use real funds.';
  document.querySelector('.workspace-shell')?.prepend(banner);
}

function openWalletDropdown(anchor) {
  closeDropdown();
  const state = wallet.getState();

  dropdown = document.createElement('div');
  dropdown.className = 'wallet-dropdown';
  dropdown.setAttribute('role', 'menu');
  dropdown.setAttribute('aria-label', 'Adena wallet menu');

  const addressRow = document.createElement('div');
  addressRow.className = 'wallet-address-row';
  const addressLabel = document.createElement('div');
  const small = document.createElement('small');
  small.textContent = 'Adena address';
  const full = document.createElement('strong');
  full.textContent = state.address;
  addressLabel.append(small, full);
  const copyButton = document.createElement('button');
  copyButton.type = 'button';
  copyButton.className = 'wallet-menu-icon';
  copyButton.textContent = 'Copy';
  copyButton.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(state.address);
      toast('Address copied');
    } catch (_error) {
      toast('Could not copy the address');
    }
  });
  addressRow.append(addressLabel, copyButton);

  dropdown.appendChild(addressRow);

  const network = getNetwork(state.selectedNetwork);
  if (network.explorerAddressUrl) {
    const link = document.createElement('a');
    link.className = 'wallet-menu-item';
    link.href = getAddressExplorerUrl(state.selectedNetwork, state.address);
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = 'View on explorer';
    dropdown.appendChild(link);
  } else {
    const unavailable = document.createElement('span');
    unavailable.className = 'wallet-menu-item muted';
    unavailable.textContent = 'Explorer unavailable';
    dropdown.appendChild(unavailable);
  }

  const switchItem = document.createElement('button');
  switchItem.type = 'button';
  switchItem.className = 'wallet-menu-item';
  switchItem.textContent = 'Switch network';
  switchItem.addEventListener('click', () => {
    closeDropdown();
    const next = state.selectedNetwork === 'testnet' ? 'mainnet' : 'testnet';
    if (next === 'mainnet') openMainnetConfirmation(() => switchNetwork(next));
    else switchNetwork(next);
  });

  const disconnectItem = document.createElement('button');
  disconnectItem.type = 'button';
  disconnectItem.className = 'wallet-menu-item danger';
  disconnectItem.textContent = 'Disconnect';
  disconnectItem.addEventListener('click', () => {
    wallet.disconnect();
    closeDropdown();
    toast('Disconnected from Gooseyard');
  });

  dropdown.append(switchItem, disconnectItem);
  document.body.appendChild(dropdown);
  anchor.setAttribute('aria-expanded', 'true');

  const rect = anchor.getBoundingClientRect();
  if (window.innerWidth > 760) {
    dropdown.style.position = 'fixed';
    dropdown.style.right = `${Math.max(12, window.innerWidth - rect.right)}px`;
    dropdown.style.top = `${rect.bottom + 8}px`;
  }

  const first = dropdown.querySelector('button, a');
  first?.focus();

  window.setTimeout(() => {
    document.addEventListener('pointerdown', outsideHandler);
  }, 0);
  document.addEventListener('keydown', dropdownEscapeHandler);
  activeDropdownOutsideHandler = outsideHandler;
  activeDropdownEscapeHandler = dropdownEscapeHandler;

  function outsideHandler(event) {
    if (!dropdown?.contains(event.target) && event.target !== anchor) closeDropdown();
  }

  function dropdownEscapeHandler(event) {
    if (event.key === 'Escape') {
      closeDropdown();
      anchor.focus();
    }
  }
}

let activeDropdownOutsideHandler = null;
let activeDropdownEscapeHandler = null;

function closeDropdown() {
  if (!dropdown) return;
  dropdown.remove();
  dropdown = null;
  document.querySelector('#wallet-main-button')?.setAttribute('aria-expanded', 'false');
  if (activeDropdownEscapeHandler) document.removeEventListener('keydown', activeDropdownEscapeHandler);
  if (activeDropdownOutsideHandler) document.removeEventListener('pointerdown', activeDropdownOutsideHandler);
  activeDropdownEscapeHandler = null;
  activeDropdownOutsideHandler = null;
}

export function openMainnetConfirmation(onConfirm) {
  if (activeConfirm) {
    if (typeof activeConfirm.close === 'function' && activeConfirm.open) activeConfirm.close();
    activeConfirm.remove();
  }
  const modal = document.createElement('dialog');
  modal.className = 'settings-dialog wallet-confirm-dialog';
  modal.setAttribute('aria-labelledby', 'mainnet-confirm-title');
  modal.setAttribute('closedby', 'any');
  modal.innerHTML = `
    <div class="eyebrow"><span></span> Mainnet confirmation</div>
    <h1 id="mainnet-confirm-title">Switch to Mainnet?</h1>
    <p>Mainnet uses real funds. Transactions are irreversible and there is no faucet.</p>
    <label class="wallet-confirm-check"><input id="mainnet-confirm-checkbox" type="checkbox" /><span>I understand the risks.</span></label>
    <div class="wallet-confirm-actions"><button id="mainnet-cancel" class="button button-secondary" type="button" autofocus>Cancel</button><button id="mainnet-confirm" class="button button-danger" type="button" disabled>Confirm</button></div>
  `;
  document.body.appendChild(modal);
  activeConfirm = modal;

  const checkbox = modal.querySelector('#mainnet-confirm-checkbox');
  const confirm = modal.querySelector('#mainnet-confirm');
  checkbox.addEventListener('change', () => { confirm.disabled = !checkbox.checked; });
  modal.querySelector('#mainnet-cancel').addEventListener('click', () => closeConfirm('cancel'));
  confirm.addEventListener('click', () => { closeConfirm('confirm'); onConfirm(); });

  if (!('closedBy' in HTMLDialogElement.prototype)) {
    const outside = (event) => {
      const r = modal.getBoundingClientRect();
      return event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom;
    };
    let pressedOutside = false;
    modal.addEventListener('pointerdown', (event) => { pressedOutside = outside(event); });
    modal.addEventListener('pointerup', (event) => { if (pressedOutside && outside(event)) closeConfirm('cancel'); });
  }

  modal.addEventListener('close', () => {
    modal.returnValue = '';
    if (activeConfirm === modal) activeConfirm = null;
    modal.remove();
  });

  function closeConfirm(reason = 'cancel') {
    if (typeof modal.close === 'function' && modal.open) modal.close(reason);
    else {
      if (activeConfirm === modal) activeConfirm = null;
      modal.remove();
    }
  }

  try {
    if (typeof modal.showModal === 'function') modal.showModal();
    else modal.setAttribute('open', '');
  } catch (_error) {
    modal.setAttribute('open', '');
  }
}
