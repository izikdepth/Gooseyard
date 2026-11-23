import { deployContract, normalizeDeployNetwork } from '../api.js';
import * as wallet from '../wallet.js';
import * as storage from '../storage.js';
import { getAddressExplorerUrl, getNetwork, getTransactionExplorerUrl } from '../config/networks.js';

export function renderDeploy(container, project) {
  container.innerHTML = `
    <div class="deploy-layout">
      <section class="deploy-main">
        <div class="deploy-heading"><div><div class="eyebrow"><span></span> Deploy</div><h2>Deploy contract</h2></div><span id="deploy-status-pill" class="status-pill neutral">Ready</span></div>

        <div class="deploy-card">
          <div class="deploy-field"><label for="deploy-network">Network</label><div class="network-options"><button class="network-option active" type="button" data-network="testnet"><span class="network-light"></span><div><strong>Onyx testnet</strong><small>onyx-1 · recommended</small></div><span class="network-selected">Selected</span></button><button class="network-option" type="button" data-network="mainnet"><span class="network-light mainnet"></span><div><strong>Gno mainnet</strong><small>Real funds · explicit confirmation</small></div><span class="network-selected">Mainnet</span></button></div></div>

          <div class="deploy-grid">
            <div class="deploy-field"><label for="package-path">Package path</label><input id="package-path" type="text" value="gno.land/r/nubia/${safeName(project.name)}" /></div>
            <div class="deploy-field"><label for="deploy-sender">Sender address</label><input id="deploy-sender" type="text" placeholder="Connect Adena or enter g1…" /><button id="deploy-connect-wallet" class="wallet-inline-button" type="button">Connect Adena</button></div>
          </div>

          <div class="deploy-grid">
            <div class="deploy-field"><label for="gas-wanted">Gas wanted</label><input id="gas-wanted" type="text" value="2000000" /></div>
            <div class="deploy-field"><label for="gas-fee">Gas fee</label><input id="gas-fee" type="text" value="1000000ugnot" /></div>
          </div>

          <div class="deploy-field"><label for="deploy-memo">Memo <span>(optional)</span></label><input id="deploy-memo" type="text" placeholder="Nubia deployment" /></div>

          <div class="deploy-warning"><span>i</span><p>The backend currently queues deployment requests; it does not submit chain transactions or sign with Adena. Wallet support is prepared for when signing is available.</p></div>

          <button id="deploy-button" class="button button-primary deploy-button" type="button">Deploy to Testnet (Onyx) <span aria-hidden="true">→</span></button>
        </div>
      </section>

      <aside class="deploy-status-pane" aria-label="Deployment status"><div class="deploy-status-heading"><span>Deployment</span><span id="job-status-dot" class="status-dot"></span></div><div id="deploy-result" class="deploy-result empty-state"><div class="empty-icon">↑</div><h3>No deployment yet</h3><p>Configure the target and queue a deployment request.</p></div></aside>
    </div>

    <div id="mainnet-confirm" class="confirm-backdrop" hidden><div class="confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="confirm-title"><div class="eyebrow"><span></span> Mainnet confirmation</div><h2 id="confirm-title">Deploy to Gno mainnet?</h2><p>Mainnet deployments use real chain funds and cannot be treated as a test.</p><div class="confirm-actions"><button id="cancel-mainnet" class="button button-secondary" type="button">Cancel</button><button id="confirm-mainnet" class="button button-danger" type="button">Confirm mainnet</button></div></div></div>

    <div id="deploy-wallet-gate" class="deploy-wallet-gate" role="status"></div>
  `;

  let selectedNetwork = wallet.getState().selectedNetwork;
  const networkButtons = container.querySelectorAll('.network-option');
  const deployButton = container.querySelector('#deploy-button');
  const senderInput = container.querySelector('#deploy-sender');
  const statusPill = container.querySelector('#deploy-status-pill');
  const result = container.querySelector('#deploy-result');
  const confirmDialog = container.querySelector('#mainnet-confirm');
  const walletGate = container.querySelector('#deploy-wallet-gate');

  function updateDeployWalletGate(state) {
    if (!walletGate) return;
    if (!state.installed) {
      walletGate.textContent = 'Connect Adena or install Adena before deploying.';
      deployButton.disabled = true;
      deployButton.title = 'Connect your wallet';
    } else if (!state.connected) {
      walletGate.textContent = 'Connect Adena before deploying.';
      deployButton.disabled = true;
      deployButton.title = 'Connect your wallet';
    } else {
      const selected = getNetwork(state.selectedNetwork);
      if (state.walletChainId !== selected.chainId) {
        walletGate.textContent = 'Wallet is on the wrong network.';
        deployButton.disabled = true;
        deployButton.title = 'Wallet is on the wrong network';
      } else {
        walletGate.textContent = `Ready to deploy on ${selected.label}.`;
        deployButton.disabled = false;
        deployButton.title = `Deploy on ${selected.label}`;
      }
    }
  }

  networkButtons.forEach((button) => {
    button.addEventListener('click', () => {
      networkButtons.forEach((item) => item.classList.remove('active'));
      button.classList.add('active');
      selectedNetwork = button.dataset.network;
      deployButton.innerHTML = selectedNetwork === 'mainnet'
        ? 'Review mainnet deployment <span aria-hidden="true">→</span>'
        : 'Deploy to Testnet (Onyx) <span aria-hidden="true">→</span>';
    });
  });

  container.querySelector('#deploy-connect-wallet').addEventListener('click', async () => {
    try {
      const response = await wallet.connect();
      if (!response.ok) throw new Error(response.error);
      senderInput.value = response.address;
      window.dispatchEvent(new CustomEvent('nubia:toast', { detail: 'Adena wallet connected' }));
    } catch (error) {
      result.className = 'deploy-result error-state';
      result.innerHTML = '<h3>Wallet connection failed</h3>';
      const detail = document.createElement('p');
      detail.textContent = error.message;
      result.appendChild(detail);
    }
  });

  deployButton.addEventListener('click', () => {
    if (selectedNetwork === 'mainnet') {
      confirmDialog.hidden = false;
      container.querySelector('#cancel-mainnet').focus();
    } else {
      queueDeployment();
    }
  });

  container.querySelector('#cancel-mainnet').addEventListener('click', () => { confirmDialog.hidden = true; deployButton.focus(); });
  container.querySelector('#confirm-mainnet').addEventListener('click', () => {
    confirmDialog.hidden = true;
    queueDeployment();
  });

  async function queueDeployment() {
    const walletState = wallet.getState();
    const selected = getNetwork(walletState.selectedNetwork);
    if (!walletState.installed) {
      showDeployError('Adena is not installed.');
      return;
    }
    if (!walletState.connected) {
      showDeployError('Connect your wallet.');
      return;
    }
    if (walletState.walletChainId !== selected.chainId) {
      showDeployError('Wallet is on the wrong network.');
      return;
    }

    const packagePath = container.querySelector('#package-path').value.trim();
    const sender = senderInput.value.trim();
    if (!project.source.trim()) {
      showDeployError('Contract source is missing. Generate or paste source in Create first.');
      return;
    }
    if (!packagePath) {
      container.querySelector('#package-path').focus();
      showDeployError('Package path is required.');
      return;
    }

    deployButton.disabled = true;
    deployButton.textContent = 'Queueing…';
    statusPill.className = 'status-pill running';
    statusPill.textContent = 'Running';
    result.className = 'deploy-result loading-state';
    result.innerHTML = '<div class="test-skeleton"></div><div class="test-skeleton short"></div><p>Sending deployment request…</p>';

    try {
      const response = await deployContract({
        network: normalizeDeployNetwork(wallet.getState().selectedNetwork),
        no_wait: false,
        name: safeName(project.name),
        package_path: packagePath,
        source: project.source,
        sender,
        gas_wanted: container.querySelector('#gas-wanted').value.trim(),
        gas_fee: container.querySelector('#gas-fee').value.trim(),
        memo: container.querySelector('#deploy-memo').value.trim()
      });

      statusPill.className = 'status-pill passed';
      statusPill.textContent = 'Queued';
      result.className = 'deploy-result success-state';
      result.replaceChildren();

      const heading = document.createElement('h3');
      heading.textContent = 'Deployment queued';
      const statusRow = document.createElement('div');
      statusRow.className = 'deploy-status-row';
      statusRow.append(makeLabel('Status'), makeValue(response.status || 'queued'));
      const networkRow = document.createElement('div');
      networkRow.className = 'deploy-status-row';
      networkRow.append(makeLabel('Network'), makeValue(response.network || 'onyx'));
      const jobRow = document.createElement('div');
      jobRow.className = 'deploy-status-row';
      jobRow.append(makeLabel('Job ID'), makeValue(response.job_id || 'Not returned'));
      const packageRow = document.createElement('div');
      packageRow.className = 'deploy-status-row';
      packageRow.append(makeLabel('Package'), makeValue(response.package_path || packagePath));
      const submitted = document.createElement('p');
      submitted.className = 'deploy-message';
      submitted.textContent = response.message || 'Request accepted.';

      const links = document.createElement('div');
      links.className = 'deploy-explorer-links';

      const networkKey = wallet.getState().selectedNetwork;
      const packageLinkUrl = getAddressExplorerUrl(networkKey, packagePath);
      if (packageLinkUrl) {
        const packageLink = document.createElement('a');
        packageLink.href = packageLinkUrl;
        packageLink.target = '_blank';
        packageLink.rel = 'noopener noreferrer';
        packageLink.textContent = 'View package on explorer';
        links.appendChild(packageLink);
      }

      const txHash = response.tx_hash || response.txHash || response.hash || '';
      const txLinkUrl = getTransactionExplorerUrl(networkKey, txHash);
      if (txLinkUrl) {
        const txLink = document.createElement('a');
        txLink.href = txLinkUrl;
        txLink.target = '_blank';
        txLink.rel = 'noopener noreferrer';
        txLink.textContent = 'View transaction';
        links.appendChild(txLink);
      }

      if (!links.children.length) {
        const address = document.createElement('p');
        address.className = 'deploy-address';
        address.textContent = 'Transaction and package links are unavailable because the backend did not return a transaction hash or a deployed package address.';
        links.appendChild(address);
      }

      result.append(heading, statusRow, networkRow, jobRow, packageRow, submitted, links);

      const history = Array.isArray(project.deployHistory) ? project.deployHistory.slice() : [];
      history.unshift({
        network: wallet.getState().selectedNetwork,
        packagePath,
        txHash: response.tx_hash || response.txHash || response.hash || '',
        address: response.address || sender,
        time: Date.now()
      });
      project.deployHistory = history.slice(0, 50);
      project.updatedAt = Date.now();
      await storage.projects.save(project);

      if (!await storage.get('backup.firstProjectPromptShown', false)) {
        await storage.set('backup.firstProjectPromptShown', true);
        window.dispatchEvent(new CustomEvent('nubia:toast', { detail: 'Export a backup from Settings → Data and storage.' }));
      }
    } catch (error) {
      showDeployError(error.message);
    } finally {
      deployButton.disabled = false;
      deployButton.innerHTML = selectedNetwork === 'mainnet'
        ? 'Review mainnet deployment <span aria-hidden="true">→</span>'
        : 'Deploy to Testnet (Onyx) <span aria-hidden="true">→</span>';
    }
  }

  function showDeployError(message) {
    statusPill.className = 'status-pill failed';
    statusPill.textContent = 'Failed';
    result.className = 'deploy-result error-state';
    result.replaceChildren();
    const heading = document.createElement('h3');
    heading.textContent = 'Deployment not accepted';
    const detail = document.createElement('p');
    detail.textContent = message;
    result.append(heading, detail);
  }

  wallet.subscribe(updateDeployWalletGate);
}

function safeName(name) {
  return String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'nubia-contract';
}

function makeLabel(text) {
  const element = document.createElement('span');
  element.className = 'deploy-status-label';
  element.textContent = text;
  return element;
}

function makeValue(text) {
  const element = document.createElement('strong');
  element.className = 'deploy-status-value';
  element.textContent = text;
  return element;
}
