import { prepareDeploy, estimateFee, getBalance, getTx, recordDeployMetric } from "../api.js?v=20261205-v12";
import { assertSavedCode } from "../generation-stream.js?v=20261205-v12";
import { isBackendFailure, showBackendFailure } from "../backend-errors.js";
import * as wallet from "../wallet.js";
import * as storage from "../storage.js";
import { ensureTree, packageDirectories, contractFiles, primaryContractFile, slugName, resolveDeployPackagePath } from "../files/model.js?v=20261205-v12";
import {
  getAddressExplorerUrl,
  getNetwork,
  getTransactionExplorerUrl,
} from "../config/networks.js";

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

  container.innerHTML = `
    <div class="deploy-layout">
      <section class="deploy-main">
        <div class="deploy-heading"><div><div class="eyebrow"><span></span> Deploy</div><h2>Deploy contract</h2></div><span id="deploy-status-pill" class="status-pill neutral">Ready</span></div>

        <div class="deploy-card">
          <div class="deploy-field"><label for="deploy-network">Network</label><div class="network-options"><button class="network-option active" type="button" data-network="testnet"><span class="network-light"></span><div><strong>Onyx testnet</strong><small>onyx-1 · recommended</small></div><span class="network-selected">Selected</span></button><button class="network-option" type="button" data-network="mainnet"><span class="network-light mainnet"></span><div><strong>Gno mainnet</strong><small>Real funds · explicit confirmation</small></div><span class="network-selected">Mainnet</span></button></div></div>

          <div class="deploy-grid">
            <div class="deploy-field"><label for="package-path">Package path</label><input id="package-path" type="text" value="${defaultPackagePath}" /><small class="field-note">Deploy under your wallet namespace (<code>gno.land/r/&lt;your-address&gt;/&lt;realm&gt;</code>) unless you registered an on-chain username.</small></div>
            <div class="deploy-field"><label for="deploy-sender">Sender address</label><input id="deploy-sender" type="text" placeholder="Connect Adena or enter g1…" /><button id="deploy-connect-wallet" class="wallet-inline-button" type="button">Connect Adena</button></div>
          </div>

          <div class="deploy-grid">
            <div class="deploy-field"><label for="gas-wanted">Gas wanted</label><input id="gas-wanted" type="text" value="2000000" /></div>
            <div class="deploy-field"><label for="gas-fee">Gas fee</label><input id="gas-fee" type="text" value="1000000ugnot" /></div>
          </div>

          <div class="deploy-field"><label for="deploy-memo">Memo <span>(optional)</span></label><input id="deploy-memo" type="text" placeholder="Gooseyard deployment" /></div>

          <div class="deploy-warning"><span>i</span><p>The backend prepares an unsigned transaction and estimates the fee. Adena signs and broadcasts it; your keys never leave the wallet.</p></div>

          <button id="deploy-button" class="button button-primary deploy-button" type="button">Deploy to Testnet (Onyx) <span aria-hidden="true">→</span></button>
        </div>
      </section>

      <aside class="deploy-status-pane" aria-label="Deployment status"><div class="deploy-status-heading"><span>Pre-flight</span><span id="job-status-dot" class="status-dot"></span></div><div class="preflight-panel"><dl class="preflight-checks"><div><dt>Tests passed</dt><dd id="preflight-tests" class="preflight-neutral">Not run</dd></div><div><dt>No critical audit findings</dt><dd id="preflight-audit" class="preflight-neutral">Not run</dd></div><div><dt>Code unchanged since checks</dt><dd id="preflight-stale" class="preflight-neutral">Unknown</dd></div><div><dt>Wallet network</dt><dd id="preflight-wallet" class="preflight-neutral">Checking</dd></div></dl><div class="fee-note"><strong>Estimated fee</strong><span>Unavailable — the backend/RPC does not return a fee estimate.</span></div><div class="deploy-history"><h3>Deploy history</h3><div id="deploy-history-list"></div></div></div><div id="deploy-result" class="deploy-result empty-state"><div class="empty-icon">↑</div><h3>No deployment yet</h3><p>Configure the target and queue a deployment request.</p></div></aside>
    </div>

    <div id="mainnet-confirm" class="confirm-backdrop" hidden><div class="confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="confirm-title"><div class="eyebrow"><span></span> Mainnet confirmation</div><h2 id="confirm-title">Deploy to Gno mainnet?</h2><p>Mainnet deployments use real chain funds and cannot be treated as a test.</p><div class="confirm-actions"><button id="cancel-mainnet" class="button button-secondary" type="button">Cancel</button><button id="confirm-mainnet" class="button button-danger" type="button">Confirm mainnet</button></div></div></div>

    <div id="deploy-wallet-gate" class="deploy-wallet-gate" role="status"></div>
  `;

  let selectedNetwork = wallet.getState().selectedNetwork;
  const networkButtons = container.querySelectorAll(".network-option");
  const deployButton = container.querySelector("#deploy-button");
  const senderInput = container.querySelector("#deploy-sender");
  const result = container.querySelector("#deploy-result");
  const statusPill = container.querySelector("#deploy-status-pill");
  const confirmDialog = container.querySelector("#mainnet-confirm");
  const walletGate = container.querySelector("#deploy-wallet-gate");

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
    if (!walletGate) return;
    if (!state.installed) {
      walletGate.textContent =
        "Connect Adena or install Adena before deploying.";
      deployButton.disabled = true;
      deployButton.title = "Connect your wallet";
    } else if (!state.connected) {
      walletGate.textContent = "Connect Adena before deploying.";
      deployButton.disabled = true;
      deployButton.title = "Connect your wallet";
    } else {
      const selected = getNetwork(state.selectedNetwork);
      if (state.walletChainId !== selected.chainId) {
        walletGate.textContent = "Wallet is on the wrong network.";
        deployButton.disabled = true;
        deployButton.title = "Wallet is on the wrong network";
      } else {
        walletGate.textContent = `Ready to deploy on ${selected.label}.`;
        deployButton.disabled = false;
        deployButton.title = `Deploy on ${selected.label}`;
      }
    }
  }

  networkButtons.forEach((button) => {
    button.addEventListener("click", () => {
      networkButtons.forEach((item) => item.classList.remove("active"));
      button.classList.add("active");
      selectedNetwork = button.dataset.network;
      deployButton.innerHTML =
        selectedNetwork === "mainnet"
          ? 'Review mainnet deployment <span aria-hidden="true">→</span>'
          : 'Deploy to Testnet (Onyx) <span aria-hidden="true">→</span>';
      refreshPreparedDeploy();
    });
  });

  container
    .querySelector("#deploy-connect-wallet")
    .addEventListener("click", async () => {
      try {
        const response = await wallet.connect();
        if (!response.ok) throw new Error(response.error);
        senderInput.value = response.address;
        window.dispatchEvent(
          new CustomEvent("gooseyard:toast", { detail: "Adena wallet connected" }),
        );
      } catch (error) {
      if (isBackendFailure(error)) showBackendFailure(container, error);
        result.className = "deploy-result error-state";
        result.innerHTML = "<h3>Wallet connection failed</h3>";
        const detail = document.createElement("p");
        detail.textContent = error.message;
        result.appendChild(detail);
      }
    });

  deployButton.addEventListener("click", () => {
    try { assertSavedCode(project, "Deployment"); } catch (error) { result.className = "deploy-result error-state"; result.textContent = error.message; return; }
    if (selectedNetwork === "mainnet") {
      confirmDialog.hidden = false;
      container.querySelector("#cancel-mainnet").focus();
    } else {
      queueDeployment();
    }
  });

  container.querySelector("#cancel-mainnet").addEventListener("click", () => {
    confirmDialog.hidden = true;
    deployButton.focus();
  });
  container.querySelector("#confirm-mainnet").addEventListener("click", () => {
    confirmDialog.hidden = true;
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
    const memo = container.querySelector("#deploy-memo")?.value.trim() || "";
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

  window.setInterval(() => {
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
    try {
      const balance = await getBalance(network, state.address);
      const value = String(
        balance.balance?.result?.response?.ResponseBase?.Data ||
          balance.balance ||
          "",
      );
      const preflight = container.querySelector("#preflight-wallet");
      if (preflight)
        preflight.textContent = value
          ? `Balance: ${value}`
          : "Balance unavailable";
    } catch (_error) {
      // Balance unavailability is non-destructive; testnet may still deploy with a warning.
    }
  }
  wallet.subscribe((state) => {
    updateDeployWalletGate(state);
    refreshBalance();
    refreshPreparedDeploy();
  });

  async function queueDeployment() {
    const walletState = wallet.getState();
    const selected = getNetwork(walletState.selectedNetwork);
    if (!walletState.installed) {
      showDeployError("Adena is not installed.");
      return;
    }
    if (!walletState.connected) {
      showDeployError("Connect your wallet.");
      return;
    }
    if (walletState.walletChainId !== selected.chainId) {
      showDeployError("Wallet is on the wrong network.");
      return;
    }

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
      const proceed = window.confirm(
        `Pre-flight checks failed: ${preflightProblems.join(" and ")}. Deploy anyway?`,
      );
      if (!proceed) {
        showDeployError(
          `Deployment stopped: ${preflightProblems.join(" and ")}. Fix the issues or choose to continue.`,
        );
        return;
      }
    }

    const network = selected.key === "mainnet" ? "gnoland-1" : "onyx-1";
    const memo = container.querySelector("#deploy-memo").value.trim();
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

    try {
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
      deployButton.disabled = false;
      deployButton.innerHTML =
        selectedNetwork === "mainnet"
          ? 'Review mainnet deployment <span aria-hidden="true">→</span>'
          : 'Deploy to Testnet (Onyx) <span aria-hidden="true">→</span>';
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
    const chainId = getNetwork(record.network).chainId;
    recordDeployMetric({
      network: chainId,
      package_path: record.packagePath || "",
      tx_hash: record.txHash || "",
      creator: record.address || "",
    }).catch(() => {});
  }

  async function saveFailedDeploy(project, record) {
    const history = Array.isArray(project.deployHistory)
      ? project.deployHistory.slice()
      : [];
    history.unshift({ ...record, status: "failed" });
    project.deployHistory = history.slice(0, 50);
    project.updatedAt = Date.now();
    await storage.projects.save(project);
    const chainId = getNetwork(record.network).chainId;
    recordDeployMetric({
      network: chainId,
      package_path: record.packagePath || "",
      tx_hash: record.txHash || "",
      creator: record.address || "",
    }).catch(() => {});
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
