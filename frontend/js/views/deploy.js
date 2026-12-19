import { prepareDeploy, estimateFee, getBalance, getTx } from "../api.js";
import { assertSavedCode } from "../generation-stream.js";
import { isBackendFailure, showBackendFailure } from "../backend-errors.js";
import * as wallet from "../wallet.js";
import * as storage from "../storage.js";
import { ensureTree, packageDirectories, contractFiles, primaryContractFile, slugName, resolveDeployPackagePath } from "../files/model.js";
import { mountContractLoader } from "./contract-loader.js";
import { bindResizableHandles, clampSize, setCssPx } from "../ui/resizable.js";
import { openConfirmDialog } from "../ui/confirm-dialog.js";
import {
  getAddressExplorerUrl,
  getNetwork,
  getTransactionExplorerUrl,
} from "../config/networks.js";

export function formatGnoBalance(payload, fallbackCoins = "") {
  let raw = "";
  let hasEmptyResponse = false;
  if (typeof payload === "string") {
    raw = payload;
  } else if (payload && typeof payload === "object") {
    const respBase =
      payload.balance?.response?.ResponseBase ||
      payload.balance?.result?.response?.ResponseBase;
    if (typeof payload.balance === "string") {
      raw = payload.balance;
    } else if (typeof respBase?.Data === "string") {
      raw = respBase.Data;
    } else if (respBase && respBase.Data == null && !respBase.Error) {
      hasEmptyResponse = true;
    } else if (typeof payload.balance?.response?.value === "string") {
      raw = payload.balance.response.value;
    }
  }

  raw = String(raw || "").trim();
  if (!raw && fallbackCoins) raw = String(fallbackCoins).trim();
  if (!raw) return hasEmptyResponse ? "0 GNOT" : "";

  if (!/^\d+[a-zA-Z/]+$/.test(raw) && /^[A-Za-z0-9+/=]+$/.test(raw) && raw.length % 4 === 0) {
    try {
      const decoded = globalThis.atob(raw).trim();
      if (decoded) raw = decoded;
    } catch (_error) {}
  }

  raw = raw.replace(/^"+|"+$/g, "").trim();
  if (!raw) return hasEmptyResponse ? "0 GNOT" : "";

  const ugnotMatch = raw.match(/^(\d+)ugnot$/i);
  if (ugnotMatch) {
    const amount = Number(ugnotMatch[1]);
    if (!Number.isFinite(amount) || amount === 0) return "0 GNOT";
    if (amount >= 1000) {
      const gnot = amount / 1_000_000;
      return `${gnot.toLocaleString("en-US", { maximumFractionDigits: 6 })} GNOT`;
    }
    return `${amount} ugnot`;
  }
  return raw;
}

export function renderDeploy(container, project) {
  ensureTree(project);
  const primaryGno = primaryContractFile(project);
  if (primaryGno) project.source = primaryGno.content;

  const dirs = packageDirectories(project);
  const activeDir =
    project.selectedPackage && dirs.includes(project.selectedPackage)
      ? project.selectedPackage
      : dirs[0] || "";
  const modFile = contractFiles(project, activeDir).find((f) =>
    /(^|\/)gnomod\.toml$/i.test(f.path),
  );
  const modMatch = modFile?.content?.match(/^\s*module\s*=\s*"([^"]+)"/m);
  const initialWalletAddress = wallet.getState().address || "";
  const defaultPackagePath = resolveDeployPackagePath(
    modMatch?.[1] || project.packagePath || "",
    initialWalletAddress,
    project.name,
  );

  const initialNetwork = wallet.getState().selectedNetwork || "testnet";
  container.innerHTML = `
    <div class="deploy-layout">
      <section class="deploy-main">
        <div class="deploy-heading"><div><div class="eyebrow"><span></span> Deploy</div><h2>Deploy contract</h2></div><span id="deploy-status-pill" class="status-pill neutral">Ready</span></div>

        <div class="deploy-card">
          <div class="deploy-field">
            <label for="deploy-network">Switch chain</label>
            <select id="deploy-network" class="chain-select" name="network">
              <button><selectedcontent></selectedcontent></button>
              <option value="testnet"${initialNetwork !== "mainnet" ? " selected" : ""}>
                <span class="network-light" aria-hidden="true"></span>
                <span class="chain-option-text">
                  <strong class="chain-option-name">Onyx testnet</strong>
                  <span class="sr-only"> (</span><small class="chain-option-id">onyx-1</small><span class="sr-only">)</span>
                </span>
              </option>
              <option value="mainnet"${initialNetwork === "mainnet" ? " selected" : ""}>
                <span class="network-light mainnet" aria-hidden="true"></span>
                <span class="chain-option-text">
                  <strong class="chain-option-name">Gno mainnet</strong>
                  <span class="sr-only"> (</span><small class="chain-option-id">gnoland-1</small><span class="sr-only">)</span>
                </span>
              </option>
            </select>
          </div>

          <div class="deploy-grid">
            <div class="deploy-field deploy-grid-col"><div class="deploy-label-row"><label for="package-path">Package path</label><button id="package-path-info-btn" class="info-icon-button" type="button" aria-expanded="false" aria-controls="package-path-hint" aria-label="Package path namespace info" title="About package path namespaces">i</button></div><input id="package-path" type="text" value="${defaultPackagePath}" /><small id="package-path-hint" class="field-note" hidden>Deploy under your wallet namespace (<code>gno.land/r/&lt;your-address&gt;/&lt;realm&gt;</code>) unless you registered an on-chain username.</small><div class="pane-resize-handle vertical right" data-resize="grid-split" role="separator" aria-orientation="vertical" aria-label="Resize package path and sender columns" tabindex="0" title="Drag to resize; double-click to reset"></div></div>
            <div class="deploy-field deploy-grid-col"><label for="deploy-sender">Sender address</label><input id="deploy-sender" type="text" value="${initialWalletAddress}" placeholder="Connect Adena in header or enter g1…" /></div>
          </div>

          <div class="deploy-field"><label for="deploy-memo">Memo <span>(optional)</span></label><input id="deploy-memo" type="text" value="gooseyard" placeholder="gooseyard" /></div>

          <div class="deploy-actions"><button id="deploy-button" class="button button-primary deploy-button" type="button">${initialNetwork === "mainnet" ? "Deploy to Mainnet" : "Deploy to Testnet (Onyx)"} <span aria-hidden="true">→</span></button></div>
          <div class="pane-resize-handle vertical right" data-resize="card-width" role="separator" aria-orientation="vertical" aria-label="Resize deploy card width" tabindex="0" title="Drag to resize; double-click to reset"></div>
          <div class="pane-resize-handle horizontal bottom" data-resize="card-height" role="separator" aria-orientation="horizontal" aria-label="Resize deploy card height" tabindex="0" title="Drag to resize; double-click to reset"></div>
        </div>
        <div class="deploy-card abi-panel" id="contract-loader"></div>
      </section>

      <aside class="deploy-status-pane" aria-label="Deployment status"><div class="pane-resize-handle vertical left" data-resize="status-width" role="separator" aria-orientation="vertical" aria-label="Resize pre-flight and deployment status panel" tabindex="0" title="Drag to resize; double-click to reset"></div><div class="deploy-status-heading"><span>Pre-flight</span><span id="job-status-dot" class="status-dot"></span></div><div class="preflight-panel"><dl class="preflight-checks"><div><dt>Tests passed</dt><dd id="preflight-tests" class="preflight-neutral">Not run</dd></div><div><dt>No critical audit findings</dt><dd id="preflight-audit" class="preflight-neutral">Not run</dd></div><div><dt>Code unchanged since checks</dt><dd id="preflight-stale" class="preflight-neutral">Unknown</dd></div><div><dt>Wallet network</dt><dd id="preflight-wallet" class="preflight-neutral">Checking</dd></div></dl><div class="fee-note"><strong>Estimated fee</strong><span>Unavailable — the backend/RPC does not return a fee estimate.</span></div><div class="deploy-history"><h3>Deploy history</h3><div id="deploy-history-list"></div></div><div class="pane-resize-handle horizontal bottom" data-resize="preflight-height" role="separator" aria-orientation="horizontal" aria-label="Resize pre-flight section" tabindex="0" title="Drag to resize; double-click to reset"></div></div><div id="deploy-result" class="deploy-result empty-state"><div class="empty-icon">↑</div><h3>No deployment yet</h3><p>Configure the target and queue a deployment request.</p></div></aside>
    </div>
  `;

  const deployLayout = container.querySelector(".deploy-layout");
  const deployMain = container.querySelector(".deploy-main");
  const deployCard = container.querySelector(".deploy-card");
  const deployGrid = container.querySelector(".deploy-grid");
  const statusPane = container.querySelector(".deploy-status-pane");
  const preflightPanel = container.querySelector(".preflight-panel");
  bindResizableHandles({
    root: deployLayout,
    storageKey: "deploy.layout",
    initialState: { statusWidth: null, cardWidth: null, cardHeight: null, gridCols: null, preflightHeight: null },
    captureSnapshot: () => {
      const styles = window.getComputedStyle(deployMain);
      const padX = (parseFloat(styles.paddingLeft) || 0) + (parseFloat(styles.paddingRight) || 0);
      const cols = [...deployGrid.querySelectorAll(".deploy-grid-col")].map((el) => el.getBoundingClientRect().width);
      return {
        layoutWidth: deployLayout.clientWidth,
        mainWidth: Math.max(300, deployMain.clientWidth - padX),
        statusWidth: statusPane.getBoundingClientRect().width,
        statusHeight: statusPane.clientHeight,
        cardWidth: deployCard.getBoundingClientRect().width,
        cardHeight: deployCard.getBoundingClientRect().height,
        gridCols: cols,
        preflightHeight: preflightPanel.getBoundingClientRect().height,
      };
    },
    applyState: (state) => {
      setCssPx(deployLayout, "--deploy-status-width", state.statusWidth);
      setCssPx(deployCard, "--deploy-card-width", state.cardWidth);
      setCssPx(deployCard, "--deploy-card-height", state.cardHeight);
      if (Array.isArray(state.gridCols) && state.gridCols.length === 2) {
        deployGrid.style.setProperty("--deploy-grid-c1", `${state.gridCols[0].toFixed(3)}fr`);
        deployGrid.style.setProperty("--deploy-grid-c2", `${state.gridCols[1].toFixed(3)}fr`);
      } else {
        deployGrid.style.removeProperty("--deploy-grid-c1");
        deployGrid.style.removeProperty("--deploy-grid-c2");
      }
      setCssPx(preflightPanel, "--deploy-preflight-height", state.preflightHeight);
    },
    specs: {
      "status-width": {
        axis: "x",
        reset: (state) => { state.statusWidth = null; },
        update: (state, snap, dx) => {
          state.statusWidth = clampSize(snap.statusWidth - dx, 240, Math.max(280, snap.layoutWidth - 400));
        },
      },
      "card-width": {
        axis: "x",
        reset: (state) => { state.cardWidth = null; },
        update: (state, snap, dx) => {
          state.cardWidth = clampSize(snap.cardWidth + dx, 300, snap.mainWidth);
        },
      },
      "card-height": {
        axis: "y",
        reset: (state) => { state.cardHeight = null; },
        update: (state, snap, _dx, dy) => {
          state.cardHeight = clampSize(snap.cardHeight + dy, 260, 820);
        },
      },
      "grid-split": {
        axis: "x",
        reset: (state) => { state.gridCols = null; },
        update: (state, snap, dx) => {
          const [w1, w2] = snap.gridCols;
          const total = w1 + w2;
          if (total < 240) return;
          const next1 = clampSize(w1 + dx, 120, total - 120);
          state.gridCols = [next1, total - next1];
        },
      },
      "preflight-height": {
        axis: "y",
        reset: (state) => { state.preflightHeight = null; },
        update: (state, snap, _dx, dy) => {
          state.preflightHeight = clampSize(snap.preflightHeight + dy, 96, Math.max(160, snap.statusHeight - 180));
        },
      },
    },
  });

  let selectedNetwork = initialNetwork;
  const contractLoader = mountContractLoader(container.querySelector("#contract-loader"), {
    getNetworkKey: () => selectedNetwork,
  });
  let deployingInFlight = false;
  const networkSelect = container.querySelector("#deploy-network");
  const deployButton = container.querySelector("#deploy-button");
  const senderInput = container.querySelector("#deploy-sender");
  const result = container.querySelector("#deploy-result");
  const statusPill = container.querySelector("#deploy-status-pill");
  const pathInfoButton = container.querySelector("#package-path-info-btn");
  const pathHint = container.querySelector("#package-path-hint");

  pathInfoButton?.addEventListener("click", () => {
    if (!pathHint) return;
    const nextHidden = !pathHint.hidden;
    pathHint.hidden = nextHidden;
    pathInfoButton.setAttribute("aria-expanded", String(!nextHidden));
  });

  function syncNetworkUI(networkKey) {
    selectedNetwork = networkKey === "mainnet" ? "mainnet" : "testnet";
    if (networkSelect && networkSelect.value !== selectedNetwork) {
      networkSelect.value = selectedNetwork;
    }
    if (!deployingInFlight) {
      deployButton.disabled = false;
      deployButton.innerHTML =
        selectedNetwork === "mainnet"
          ? 'Deploy to Mainnet <span aria-hidden="true">→</span>'
          : 'Deploy to Testnet (Onyx) <span aria-hidden="true">→</span>';
    }
  }

  const testCheck = container.querySelector("#preflight-tests");
  if (project.testResults) {
    testCheck.textContent =
      project.testResults.status === "passed" ? "Passed" : "Failed";
    testCheck.className =
      project.testResults.status === "passed"
        ? "preflight-success"
        : "preflight-danger";
  }
  const auditCheck = container.querySelector("#preflight-audit");
  const criticalCount = (project.auditFindings || []).filter(
    (finding) => String(finding.severity).toLowerCase() === "critical",
  ).length;
  if (project.auditFindings?.length) {
    auditCheck.textContent = criticalCount
      ? `${criticalCount} critical`
      : "No critical findings";
    auditCheck.className = criticalCount
      ? "preflight-danger"
      : "preflight-success";
  }
  const staleCheck = container.querySelector("#preflight-stale");
  if (project.testSourceHash && project.auditSourceHash) {
    import("../source-state.js").then(({ sourceHash }) => {
      const unchanged =
        project.testSourceHash === sourceHash(project.source) &&
        project.auditSourceHash === sourceHash(project.source);
      staleCheck.textContent = unchanged ? "Current" : "Code changed";
      staleCheck.className = unchanged
        ? "preflight-success"
        : "preflight-warning";
    });
  }
  const historyList = container.querySelector("#deploy-history-list");
  function renderDeployHistory() {
    if (project.deployHistory?.length) {
      historyList.replaceChildren();
      project.deployHistory.slice(0, 10).forEach((item) => {
        const row = document.createElement("div");
        const network = document.createElement("strong");
        network.textContent = item.network || "unknown";
        const path = document.createElement("span");
        path.textContent = item.packagePath || "";
        const time = document.createElement("small");
        time.textContent = new Date(item.time).toLocaleString();
        row.append(network, path, time);
        historyList.appendChild(row);
      });
    } else {
      historyList.textContent = "No deployments for this project.";
    }
  }
  renderDeployHistory();

  function updateDeployWalletGate(state) {
    if (state.connected && state.address) {
      if (senderInput && !senderInput.value.trim()) {
        senderInput.value = state.address;
      }
      const pkgInput = container.querySelector("#package-path");
      if (pkgInput) {
        pkgInput.value = resolveDeployPackagePath(
          pkgInput.value,
          state.address,
          project.name,
        );
      }
    }
    const preflightWallet = container.querySelector("#preflight-wallet");
    if (preflightWallet) {
      preflightWallet.textContent = state.connected
        ? state.walletChainId === getNetwork(state.selectedNetwork).chainId
          ? "Right network"
          : "Wrong network"
        : "Wallet disconnected";
      preflightWallet.className =
        state.connected &&
        state.walletChainId === getNetwork(state.selectedNetwork).chainId
          ? "preflight-success"
          : "preflight-warning";
    }
    deployButton.disabled = deployingInFlight;
    if (!state.installed && !state.connected) {
      deployButton.title = "Install or connect Adena wallet to deploy";
    } else if (!state.connected) {
      deployButton.title = `Connect Adena and deploy on ${getNetwork(state.selectedNetwork).label}`;
    } else {
      const selected = getNetwork(state.selectedNetwork);
      deployButton.title = state.walletChainId !== selected.chainId
        ? `Switch Adena to ${selected.label} and deploy`
        : `Deploy on ${selected.label}`;
    }
  }

  networkSelect?.addEventListener("change", async () => {
    const next = networkSelect.value === "mainnet" ? "mainnet" : "testnet";
    syncNetworkUI(next);
    await wallet.switchNetwork(next);
    refreshBalance();
    refreshPreparedDeploy();
    contractLoader.onNetworkChange();
  });

  deployButton.addEventListener("click", () => {
    try { assertSavedCode(project, "Deployment"); } catch (error) { showDeployError(error.message); return; }
    queueDeployment();
  });

  let preparedDeploy = null;
  let feeEstimate = null;
  let feeCalculatedAt = 0;

  async function refreshPreparedDeploy() {
    const packagePath = container.querySelector("#package-path")?.value.trim();
    const sender = senderInput.value.trim() || wallet.getState().address || "";
    if (!project.source.trim() || !packagePath || !sender) return;
    const network = selectedNetwork === "mainnet" ? "gnoland-1" : "onyx-1";
    const pkgDirs = packageDirectories(project);
    const directory =
      project.selectedPackage && pkgDirs.includes(project.selectedPackage)
        ? project.selectedPackage
        : pkgDirs[0] || "";
    const deployableFiles = contractFiles(project, directory).filter((file) => /\.(gno|toml)$/i.test(file.path));
    const files = deployableFiles.map((file) => ({
      name: directory ? file.path.slice(directory.length + 1) : file.path,
      body: file.content,
    }));
    const memo = container.querySelector("#deploy-memo")?.value.trim() || "gooseyard";
    try {
      preparedDeploy = await prepareDeploy({
        network,
        package_path: packagePath,
        creator: sender,
        files,
        memo,
      });
      try {
        feeEstimate = await estimateFee({
          network,
          package_path: packagePath,
          creator: sender,
          files,
          memo,
        });
        feeCalculatedAt = Date.now();
        const feeText = `${feeEstimate.gas_fee.amount}${feeEstimate.gas_fee.denom}`;
        const feeNote = container.querySelector(".fee-note");
        if (feeNote)
          feeNote.lastElementChild.textContent = `${feeText} · ${feeEstimate.source === "simulated" ? "simulated" : "rough estimate"} · Adena will show the final amount`;
      } catch (_error) {
        feeEstimate = null;
        feeCalculatedAt = 0;
      }
    } catch (_error) {
      preparedDeploy = null;
      feeEstimate = null;
    }
  }

  const feeAgeTimer = window.setInterval(() => {
    if (!container.isConnected) {
      window.clearInterval(feeAgeTimer);
      return;
    }
    if (!feeCalculatedAt || document.visibilityState === "hidden") return;
    if (Date.now() - feeCalculatedAt > 60_000) {
      const feeNote = container.querySelector(".fee-note");
      if (feeNote)
        feeNote.lastElementChild.textContent =
          "outdated · Refresh preparation before deploying";
    }
  }, 10_000);

  container
    .querySelector("#package-path")
    ?.addEventListener("change", refreshPreparedDeploy);
  container
    .querySelector("#deploy-memo")
    ?.addEventListener("change", refreshPreparedDeploy);
  senderInput?.addEventListener("change", refreshPreparedDeploy);

  async function refreshBalance() {
    const state = wallet.getState();
    if (!state.connected || !state.address) return;
    const network =
      state.selectedNetwork === "mainnet" ? "gnoland-1" : "onyx-1";
    const preflight = container.querySelector("#preflight-wallet");
    try {
      const balance = await getBalance(network, state.address);
      const value = formatGnoBalance(balance, state.coins);
      if (preflight) {
        const rightNet = state.walletChainId === getNetwork(state.selectedNetwork).chainId;
        preflight.textContent = value
          ? rightNet
            ? `Balance: ${value}`
            : `Wrong network · ${value}`
          : rightNet
            ? "Right network · Balance unavailable"
            : "Wrong network";
      }
    } catch (_error) {
      const fallback = formatGnoBalance(null, state.coins);
      if (preflight && fallback) {
        preflight.textContent = `Balance: ${fallback}`;
      }
    }
  }
  const unsubscribeWallet = wallet.subscribe((state) => {
    if (!container.isConnected) {
      unsubscribeWallet();
      return;
    }
    syncNetworkUI(state.selectedNetwork);
    updateDeployWalletGate(state);
    refreshBalance();
    refreshPreparedDeploy();
  });

  async function ensureWalletReadyForDeploy() {
    let walletState = wallet.getState();
    const installed =
      Boolean(window.adena) || walletState.installed || (await wallet.detect());
    if (!installed) {
      showInstallAdenaPrompt();
      return null;
    }

    if (!walletState.connected || !walletState.address) {
      deployButton.disabled = true;
      deployButton.textContent = "Connecting wallet…";
      const conn = await wallet.connect();
      if (!conn.ok) {
        showDeployError(conn.error || "Connect your Adena wallet to deploy.");
        return null;
      }
      walletState = wallet.getState();
      if (walletState.address && senderInput) {
        senderInput.value = walletState.address;
      }
      const pkgInput = container.querySelector("#package-path");
      if (pkgInput && walletState.address) {
        pkgInput.value = resolveDeployPackagePath(
          pkgInput.value,
          walletState.address,
          project.name,
        );
      }
    }

    const selected = getNetwork(selectedNetwork || walletState.selectedNetwork);
    if (walletState.walletChainId !== selected.chainId) {
      deployButton.disabled = true;
      deployButton.textContent = "Switching chain…";
      const switched = await wallet.switchNetwork(selected.key);
      walletState = wallet.getState();
      if (!switched.ok || walletState.walletChainId !== selected.chainId) {
        showDeployError(
          switched.error ||
            `Switch Adena to ${selected.label} (${selected.chainId}) to deploy.`,
        );
        return null;
      }
    }

    return { walletState, selected };
  }

  async function queueDeployment() {
    if (deployingInFlight) return;
    deployingInFlight = true;
    try {
      const ready = await ensureWalletReadyForDeploy();
      if (!ready) return;
      const { walletState, selected } = ready;

      const packagePath = container.querySelector("#package-path").value.trim();
    const sender = senderInput.value.trim() || walletState.address || "";
    if (!sender) {
      showDeployError("Sender address is required. Connect Adena or enter your g1 address.");
      return;
    }
    if (!project.source.trim()) {
      showDeployError(
        "Contract source is missing. Generate or paste source in Create first.",
      );
      return;
    }
    if (!packagePath) {
      container.querySelector("#package-path").focus();
      showDeployError("Package path is required.");
      return;
    }
    const pkgMatch = packagePath.match(/^gno\.land\/(r|p)\/([a-z0-9][a-z0-9_-]*)\/(.+)$/);
    if (pkgMatch) {
      const [, kind, ns, rest] = pkgMatch;
      const isPlaceholderNs = ns === "demo" || ns === "gooseyard";
      const isDifferentAddr = /^g1[a-z0-9]+$/.test(ns) && ns !== sender;
      if (isPlaceholderNs || isDifferentAddr) {
        const suggestedPath = `gno.land/${kind}/${sender}/${rest}`;
        const reason = isPlaceholderNs
          ? `Namespace "${ns}" is not owned by your wallet and will fail with /vm.UnauthorizedUserError.`
          : `Namespace "${ns}" does not match your connected address (${sender}).`;
        showDeployNamespaceError(reason, suggestedPath);
        return;
      }
    }

    const preflightProblems = [];
    if (project.testResults && project.testResults.status !== "passed")
      preflightProblems.push("the last test run failed");
    const criticalFindings = (project.auditFindings || []).filter(
      (finding) =>
        String(finding.severity).toLowerCase() === "critical" &&
        project.findingStatuses?.[finding.id] !== "dismissed" &&
        project.findingStatuses?.[finding.id] !== "fixed",
    );
    if (criticalFindings.length)
      preflightProblems.push(
        `${criticalFindings.length} critical audit finding${criticalFindings.length > 1 ? "s" : ""} open`,
      );
    if (preflightProblems.length) {
      const proceed = await openConfirmDialog({
        title: "Pre-flight checks failed",
        message: `Pre-flight checks failed: ${preflightProblems.join(" and ")}. Deploy anyway?`,
        confirmLabel: "Deploy anyway",
        cancelLabel: "Cancel",
        tone: "primary",
      });
      if (!proceed) {
        showDeployError(
          `Deployment stopped: ${preflightProblems.join(" and ")}. Fix the issues or choose to continue.`,
        );
        return;
      }
    }

    const network = selected.key === "mainnet" ? "gnoland-1" : "onyx-1";
    const memo = container.querySelector("#deploy-memo")?.value.trim() || "gooseyard";
    const pkgDirs = packageDirectories(project);
    const directory =
      project.selectedPackage && pkgDirs.includes(project.selectedPackage)
        ? project.selectedPackage
        : pkgDirs[0] || "";
    const deployableFiles = contractFiles(project, directory).filter((file) => /\.(gno|toml)$/i.test(file.path));
    const files = deployableFiles.map((file) => ({
      name: directory ? file.path.slice(directory.length + 1) : file.path,
      body: file.content,
    }));

    deployButton.disabled = true;
    deployButton.textContent = "Preparing…";
    renderTimeline(["Waiting for signature"]);

      const prepared = await prepareDeploy({
        network,
        package_path: packagePath,
        creator: sender,
        files,
        memo,
      });
      let fee;
      try {
        fee = await estimateFee({
          network,
          package_path: packagePath,
          creator: sender,
          files,
          memo,
        });
      } catch (feeError) {
        fee = null;
      }

      const unsignedMessage = prepared.unsigned_message;
      const gasWanted = fee?.gas_wanted || prepared.suggested_gas_wanted;
      const gasFee =
        fee?.gas_fee?.amount && fee?.gas_fee?.denom
          ? `${fee.gas_fee.amount}${fee.gas_fee.denom}`
          : prepared.suggested_gas_fee;

      renderTimeline(["Waiting for signature", "Adena approval"]);
      const walletResult = await wallet.signAndBroadcast(
        unsignedMessage.messages,
        {
          chainId: selected.chainId,
          memo,
          gasWanted,
          gasFee,
        },
      );

      if (!walletResult.ok) {
        renderTimeline(["Waiting for signature", "Failed"]);
        showDeployError(walletResult.error);
        await saveFailedDeploy(project, {
          network: selected.key,
          packagePath,
          address: sender,
          txHash: "",
          time: Date.now(),
          error: walletResult.error,
        });
        renderDeployHistory();
        return;
      }

      const txHash = walletResult.txHash;
      if (!txHash) {
        renderTimeline(["Waiting for signature", "Submitted", "Failed"]);
        showDeployError(
          "Adena did not return a transaction hash. The transaction may exist, so use Check later before retrying.",
        );
        await saveFailedDeploy(project, {
          network: selected.key,
          packagePath,
          address: sender,
          txHash: "",
          time: Date.now(),
          error: "Adena did not return a transaction hash.",
        });
        renderDeployHistory();
        return;
      }

      renderTimeline(["Waiting for signature", "Submitted", "Confirming"]);
      await confirmTransaction(
        project,
        selected.key,
        network,
        packagePath,
        sender,
        txHash,
        gasWanted,
      );
    } catch (error) {
      if (isBackendFailure(error)) showBackendFailure(container, error);
      showDeployError(isBackendFailure(error)
        ? "Can't reach the backend. Please try again in a moment."
        : error.message);
    } finally {
      deployingInFlight = false;
      deployButton.disabled = false;
      syncNetworkUI(selectedNetwork);
    }
  }

  async function confirmTransaction(
    project,
    networkKey,
    chainId,
    packagePath,
    sender,
    txHash,
    gasWanted,
  ) {
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      try {
        const result = await getTx(chainId, txHash);
        if (result.status === "confirmed") {
          renderTimeline([
            "Waiting for signature",
            "Submitted",
            "Confirming",
            "Confirmed",
          ]);
          statusPill.className = "status-pill passed";
          statusPill.textContent = "Confirmed";
          const transaction = result.transaction || {};
          const gasUsed =
            transaction.tx_result?.gas_used ||
            transaction.result?.gas_used ||
            "";
          saveConfirmedDeploy(project, {
            network: networkKey,
            packagePath,
            txHash,
            address: sender,
            gasWanted,
            gasUsed,
            time: Date.now(),
          }).then(renderDeployHistory);
          showConfirmedResult(packagePath, txHash, networkKey);
          contractLoader.setPath(packagePath, { autoload: true });
          return;
        }
      } catch (_error) {
        // A temporary RPC failure does not change the submitted status.
      }
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }

    renderTimeline([
      "Waiting for signature",
      "Submitted",
      "Confirming",
      "Check later",
    ]);
    showCheckingLater(txHash, chainId);
  }

  function showDeployNamespaceError(reason, suggestedPath) {
    result.className = "deploy-result error-state";
    result.replaceChildren();
    const heading = document.createElement("h3");
    heading.textContent = "Namespace authorization required";
    const detail = document.createElement("p");
    detail.textContent = `${reason} Deploy under your wallet namespace (${suggestedPath}) unless you registered an on-chain username.`;
    const fixButton = document.createElement("button");
    fixButton.type = "button";
    fixButton.className = "button button-secondary button-small";
    fixButton.textContent = `Use ${suggestedPath}`;
    fixButton.addEventListener("click", () => {
      const pkgInput = container.querySelector("#package-path");
      if (pkgInput) pkgInput.value = suggestedPath;
      refreshPreparedDeploy();
      result.className = "deploy-result empty-state";
      result.replaceChildren();
    });
    result.append(heading, detail, fixButton);
    container.querySelector("#package-path")?.focus();
  }

  function showInstallAdenaPrompt() {
    result.className = "deploy-result error-state";
    result.replaceChildren();
    const heading = document.createElement("h3");
    heading.textContent = "Install Adena wallet";
    const detail = document.createElement("p");
    detail.textContent =
      "Install the Adena browser extension to connect your wallet and deploy contracts to Gno.";
    const actions = document.createElement("div");
    actions.className = "wallet-confirm-actions";
    const installLink = document.createElement("a");
    installLink.className = "button button-primary button-small";
    installLink.href = "https://adena.app/";
    installLink.target = "_blank";
    installLink.rel = "noopener noreferrer";
    installLink.textContent = "Install Adena →";
    actions.appendChild(installLink);
    result.append(heading, detail, actions);

    document.querySelector("#adena-install-dialog")?.remove();
    const dialog = document.createElement("dialog");
    dialog.id = "adena-install-dialog";
    dialog.className = "settings-dialog wallet-confirm-dialog";
    dialog.setAttribute("aria-labelledby", "adena-install-title");
    dialog.setAttribute("closedby", "any");
    dialog.innerHTML = `
      <div class="eyebrow"><span></span> Wallet required</div>
      <h2 id="adena-install-title">Install Adena Wallet</h2>
      <p>To deploy contracts on Gno, please install the Adena browser wallet extension and create or import an account.</p>
      <div class="wallet-confirm-actions">
        <button type="button" class="button button-secondary" data-action="close">Cancel</button>
        <a class="button button-primary" href="https://adena.app/" target="_blank" rel="noopener noreferrer">Install Adena →</a>
      </div>
    `;
    dialog.querySelector('[data-action="close"]').addEventListener("click", () => dialog.close());
    dialog.addEventListener("close", () => dialog.remove(), { once: true });
    document.body.appendChild(dialog);
    if (typeof dialog.showModal === "function") dialog.showModal();
  }

  function showDeployError(message) {
    result.className = "deploy-result error-state";
    result.replaceChildren();
    const heading = document.createElement("h3");
    heading.textContent = "Deployment failed";
    const detail = document.createElement("p");
    detail.textContent = message;
    result.append(heading, detail);
  }

  function renderTimeline(states) {
    const timeline = document.createElement("ol");
    timeline.className = "deploy-timeline";
    states.forEach((state) => {
      const item = document.createElement("li");
      item.textContent = state;
      timeline.appendChild(item);
    });
    result.className = "deploy-result success-state";
    result.replaceChildren(timeline);
  }

  function showConfirmedResult(packagePath, txHash, networkKey) {
    result.replaceChildren();
    const heading = document.createElement("h3");
    heading.textContent = "Deployment confirmed";
    const detail = document.createElement("p");
    detail.textContent = `${packagePath} was confirmed on-chain.`;
    const txUrl = getTransactionExplorerUrl(networkKey, txHash);
    result.append(heading, detail);
    if (txUrl) {
      const link = document.createElement("a");
      link.href = txUrl;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = "View transaction";
      result.appendChild(link);
    }
  }

  function showCheckingLater(txHash, chainId) {
    result.className = "deploy-result success-state";
    result.replaceChildren();
    const heading = document.createElement("h3");
    heading.textContent = "Confirmation is still pending";
    const detail = document.createElement("p");
    detail.textContent =
      "The transaction was submitted. Check it again later; it was not marked confirmed automatically.";
    const button = document.createElement("button");
    button.type = "button";
    button.className = "button button-secondary";
    button.textContent = "Keep checking";
    button.addEventListener("click", () =>
      confirmExistingTransaction(txHash, chainId),
    );
    result.append(heading, detail, button);
  }

  async function confirmExistingTransaction(txHash, chainId) {
    try {
      const result = await getTx(chainId, txHash);
      if (result.status === "confirmed") {
        renderTimeline([
          "Waiting for signature",
          "Submitted",
          "Confirming",
          "Confirmed",
        ]);
      } else {
        renderTimeline([
          "Waiting for signature",
          "Submitted",
          "Confirming",
          "Check later",
        ]);
      }
    } catch (error) {
      if (isBackendFailure(error)) showBackendFailure(container, error);
      showDeployError(isBackendFailure(error)
        ? "Can't reach the backend. Please try again in a moment."
        : error.message);
    }
  }

  async function saveConfirmedDeploy(project, record) {
    const history = Array.isArray(project.deployHistory)
      ? project.deployHistory.slice()
      : [];
    history.unshift({ ...record, status: "confirmed" });
    project.deployHistory = history.slice(0, 50);
    project.updatedAt = Date.now();
    await storage.projects.save(project);
  }

  async function saveFailedDeploy(project, record) {
    const history = Array.isArray(project.deployHistory)
      ? project.deployHistory.slice()
      : [];
    history.unshift({ ...record, status: "failed" });
    project.deployHistory = history.slice(0, 50);
    project.updatedAt = Date.now();
    await storage.projects.save(project);
  }
}


function makeLabel(text) {
  const element = document.createElement("span");
  element.className = "deploy-status-label";
  element.textContent = text;
  return element;
}

function makeValue(text) {
  const element = document.createElement("strong");
  element.className = "deploy-status-value";
  element.textContent = text;
  return element;
}
