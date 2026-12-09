import { checkBackend } from "../api.js?v=20261209-v41";
import { renderBrandLogo } from "../tab-guard.js";
import { getBackendBaseUrl } from "../config/backend.js?v=20261209-v41";
import { createProject, removeProjectFromList } from "../state.js?v=20261209-v39";
import { navigate } from "../router.js";
import { renderCreate } from "./create.js?v=20261209-v41";
import { renderTest } from "./test.js?v=20261209-v40";
import { renderAudit } from "./audit.js?v=20261209-v41";
import { renderDeploy } from "./deploy.js?v=20261209-v41";
import { openConfirmDialog } from "../ui/confirm-dialog.js?v=20261209-v40";
import { mountWalletHeader } from "../ui/wallet-header.js?v=20261207-v30";
import { openSettingsDrawer } from "./settings.js?v=20261209-v41";
import * as storage from "../storage.js";
import * as wallet from "../wallet.js";
import * as providers from "../providers.js?v=20261209-v41";
import { sourceHash, truncateAddress } from "../source-state.js";
import { openPromptModal } from "../prompt-modal.js?v=20261209-v41";
import { ensureTree, packageDirectories } from "../files/model.js?v=20261205-v12";
import { renderExplorer } from "../files/explorer.js?v=20261205-v12";
import { ProjectEditor } from "../files/editor.js?v=20261205-v12";
import { WorkspaceConsole } from "../files/console.js";
import { bindEditorKeys } from "../files/tabs.js";
import {
  adaptLegacyGeneration,
  applyOperations,
  undoLastAI,
} from "../files/ai-ops.js?v=20261205-v12";
import { icon, shortcutLabel } from "../icons.js";
import { startInlineEdit } from "../ui/inline-edit.js?v=20261207-v18";
import { bindResizableHandles, clampSize, setCssPx } from "../ui/resizable.js?v=20261207-v26";
import { cancelGeneration, discardDraft, saveDraftAtomically, isGenerationActive, reconcileStaleGeneration, recoverInterruptedDrafts, getContinuationPayload } from "../generation-stream.js?v=20261209-v37";

// Re-render cleanup: aborts stale window listeners and unsubscribes stores.
let workspaceController = null;
let workspaceUnsubscribes = [];

export async function renderWorkspace(app, projectId) {
  workspaceUnsubscribes.forEach((unsubscribe) => {
    try {
      unsubscribe();
    } catch (_error) {}
  });
  workspaceUnsubscribes = [];
  workspaceController?.abort();
  workspaceController = new AbortController();
  const listenerSignal = workspaceController.signal;

  let projects = await storage.projects.list();
  let project = projects.find((item) => item.id === projectId);
  const explicitEmpty = await storage.get("workspace.empty", false);

  if (!project) {
    if (projects.length === 0 && !explicitEmpty) {
      project = createProject("Goose");
      projects = [project];
      await storage.projects.save(project);
    } else if (projects.length > 0) {
      project = projects[0];
    } else {
      project = null;
    }
  }
  if (project && (recoverInterruptedDrafts(project) | reconcileStaleGeneration(project))) {
    storage.projects.save(project).catch(() => {});
  }

  app.innerHTML = `
    <div class="workspace-shell" id="workspace-shell">
      <aside class="workspace-sidebar" id="workspace-sidebar" aria-label="Workspace navigation">
        <div class="sidebar-brand-row"><a class="brand" href="#/"><span class="brand-mark" aria-hidden="true">${renderBrandLogo()}</span><span>Gooseyard</span></a><button id="close-sidebar" class="icon-button mobile-only" type="button" aria-label="Close sidebar">×</button></div>
        <div class="sidebar-section-title"><span>Projects <span id="project-count">${projects.length}</span></span><button id="new-project" class="button-icon new-project-button" type="button" aria-label="New project" title="New project (Ctrl/Cmd+N)"></button></div>
        <nav id="project-list" class="project-list" aria-label="Projects"></nav>
        <div class="sidebar-bottom"><button id="command-menu" class="sidebar-link" type="button" aria-label="Open command palette"><span aria-hidden="true">⌘</span><span>Command menu</span><kbd>⌘⇧P</kbd></button><button id="workspace-settings" class="sidebar-link" type="button" aria-label="Settings" aria-haspopup="dialog" aria-expanded="false" aria-controls="settings-drawer"><span aria-hidden="true">⚙</span><span>Settings</span></button><button id="toggle-sidebar" class="sidebar-link" type="button" aria-label="Collapse sidebar"><span aria-hidden="true">«</span><span>Collapse</span></button></div>
        <div class="pane-resize-handle vertical right" data-resize="sidebar-width" role="separator" aria-orientation="vertical" aria-label="Resize projects sidebar" tabindex="0" title="Drag to resize; double-click to reset"></div>
      </aside>
      <main class="workspace-main">
        <header class="workspace-header"><button id="open-sidebar" class="icon-button mobile-only" type="button" aria-label="Open sidebar">☰</button><div class="project-heading"><div><span class="project-breadcrumb">Projects /</span><h1 id="project-title"></h1></div></div><div class="workspace-actions"><div id="mode-primary-action"></div><div id="wallet-header-controls" class="wallet-header-controls"></div></div></header>
        <nav class="stage-tabs" aria-label="Contract modes"><button class="stage-tab active" data-stage="create" type="button" title="Code (Ctrl/Cmd+1)">Code</button><button class="stage-tab" data-stage="test" type="button" title="Test (Ctrl/Cmd+2)">Test <span id="test-badge" class="mode-badge" hidden></span><span id="test-stale" class="mode-badge stale" hidden>stale</span></button><button class="stage-tab" data-stage="audit" type="button" title="Audit (Ctrl/Cmd+3)">Audit <span id="audit-badge" class="mode-badge" hidden></span><span id="audit-stale" class="mode-badge stale" hidden>stale</span></button><button class="stage-tab" data-stage="deploy" type="button" title="Deploy (Ctrl/Cmd+4)">Deploy <span id="deploy-badge" class="deploy-muted">not deployed</span></button></nav>
        <section id="stage-content" class="stage-content" aria-live="polite"></section>
        <footer id="workspace-statusbar" class="workspace-statusbar" aria-label="Workspace status"><span id="status-network">Testnet</span><span id="status-wallet">Wallet not connected</span><span id="save-status">Saved locally</span><span id="status-backend">Backend checking…</span></footer>
      </main>
    </div>
    <aside id="results-dock" class="results-dock right" hidden aria-label="Results panel"><div id="results-dock-resize" class="results-dock-resize" title="Drag to resize; double-click to reset"></div><div id="results-dock-resize-width" class="pane-resize-handle vertical left" role="separator" aria-orientation="vertical" aria-label="Resize results dock width" tabindex="0" title="Drag to resize width; double-click to reset"></div><div id="results-dock-content" class="results-dock-content"></div></aside>
  `;

  mountWalletHeader(document.querySelector("#wallet-header-controls"));

  const title = document.querySelector("#project-title");
  title.textContent = project ? project.name : "No projects";
  document.title = project ? `${project.name} — Gooseyard` : "Gooseyard";

  function renderSidebarProjects() {
    renderProjectList(projects, project?.id || "", {
      onUndoAI: async (target) => {
        const createActive =
          target.id === project?.id &&
          document
            .querySelector('.stage-tab[data-stage="create"]')
            ?.classList.contains("active");
        if (createActive) {
          window.dispatchEvent(new CustomEvent("gooseyard:undo-ai"));
          return;
        }
        const reverted = await undoLastAI(target);
        window.dispatchEvent(
          new CustomEvent("gooseyard:toast", {
            detail: reverted ? "Last AI change undone" : "No AI change to undo",
          }),
        );
        if (reverted && target.id === project?.id) {
          const activeTab = document.querySelector(".stage-tab.active");
          if (activeTab?.dataset.stage) setActiveStage(activeTab.dataset.stage);
        }
      },
      onRename: (target, nameEl) => renameProject(target, nameEl),
      onDelete: (target) => deleteProject(target),
    });
  }
  renderSidebarProjects();

  document
    .querySelector("#project-title")
    .addEventListener("dblclick", () => {
      if (project) renameProject(project, title);
    });
  document.querySelector("#new-project").addEventListener("click", () => {
    const list = document.querySelector("#project-list");
    if (!list) return;
    const draft = document.createElement("div");
    draft.className = "project-item active";
    const dot = document.createElement("span");
    dot.className = "project-icon";
    const label = document.createElement("span");
    label.className = "project-name";
    draft.append(dot, label);
    list.prepend(draft);
    startInlineEdit({
      target: label,
      initialValue: "Untitled contract",
      ariaLabel: "New project name",
      allowUnchanged: true,
      onCancel: () => draft.remove(),
      onCommit: async (name) => {
        draft.remove();
        await storage.set("workspace.empty", false);
        const newProject = createProject(name);
        projects.push(newProject);
        await storage.projects.save(newProject).catch(() => {});
        navigate(`/app/project/${encodeURIComponent(newProject.id)}`);
        return true;
      },
    });
  });
  document.querySelector("#new-project")?.append(icon("plus", 16));

  document.querySelectorAll(".stage-tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      if (!project) return;
      project.stage = tab.dataset.stage;
      storage.projects.save(project).catch(() => {});
      setActiveStage(tab.dataset.stage);
    });
  });

  document
    .querySelector("#open-sidebar")
    .addEventListener("click", () =>
      document.querySelector("#workspace-sidebar").classList.add("open"),
    );
  document
    .querySelector("#close-sidebar")
    .addEventListener("click", () =>
      document.querySelector("#workspace-sidebar").classList.remove("open"),
    );

  const settingsButton = document.querySelector("#workspace-settings");
  if (settingsButton) {
    const shortcutKey = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl";
    settingsButton.title = `Settings (${shortcutKey}+,)`;
    settingsButton.addEventListener("click", () =>
      openSettingsDrawer({ trigger: settingsButton, toggle: true }),
    );
  }
  window.addEventListener(
    "gooseyard:open-settings",
    (event) => openSettingsDrawer(event.detail || {}),
    { signal: listenerSignal },
  );

  document
    .querySelector("#command-menu")
    .addEventListener("click", () => openCommandPalette(projects));
  window.addEventListener(
    "keydown",
    (event) => {
      const modifier = event.ctrlKey || event.metaKey;
      if (!modifier) return;
      const key = event.key.toLowerCase();
      if (key === ",") {
        const openDialog = document.querySelector("dialog[open]");
        if (openDialog && openDialog.id !== "settings-drawer") return;
        event.preventDefault();
        openSettingsDrawer({ trigger: settingsButton, toggle: true });
        return;
      }
      if (document.querySelector("dialog[open]")) return;
      if (key === "k") {
        event.preventDefault();
        openGenerateModal();
      } else if (key === "p" && event.shiftKey) {
        event.preventDefault();
        openCommandPalette(projects);
      } else if (key === "p") {
        event.preventDefault();
        window.dispatchEvent(new CustomEvent("gooseyard:quick-search"));
      } else if (key === "b") {
        event.preventDefault();
        document.querySelector("#toggle-sidebar")?.click();
      } else if (key === "n") {
        event.preventDefault();
        document.querySelector("#new-project")?.click();
      } else if (["1", "2", "3", "4"].includes(key)) {
        event.preventDefault();
        const stage = ["create", "test", "audit", "deploy"][Number(key) - 1];
        document.querySelector(`.stage-tab[data-stage="${stage}"]`)?.click();
      }
    },
    { signal: listenerSignal },
  );

  checkBackend()
    .then(() => {
      const status = document.querySelector("#status-backend");
      status.textContent = "Backend connected";
      status.title = "Backend is reachable";
      status.className = "";
    })
    .catch(() => {
      const status = document.querySelector("#status-backend");
      status.textContent = "Backend offline";
      status.title = "Backend is unreachable";
      status.className = "status-warning";
    });

  workspaceUnsubscribes.push(
    wallet.subscribe((state) => {
      const network = state.selectedNetwork === "mainnet" ? "Mainnet" : "Testnet";
      document.querySelector("#status-network").textContent = network;
      document.querySelector("#status-network").className =
        state.selectedNetwork === "mainnet" ? "status-warning" : "";
      document.querySelector("#status-wallet").textContent = truncateAddress(
        state.address,
      );
    }),
  );

  // Live save indicator: fires on every project save (this tab or another).
  workspaceUnsubscribes.push(
    storage.subscribe(({ type }) => {
      if (type !== "project-save") return;
      const saveStatus = document.querySelector("#save-status");
      if (!saveStatus) return;
      saveStatus.textContent = `Saved ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
    }),
  );

  function refreshModeState() {
    if (!project) return;
    const primaryFile =
      project.tree?.files?.find((file) => file.path === "realm.gno") ||
      project.tree?.files?.find((file) => /\.gno$/i.test(file.path)) ||
      project.tree?.files?.[0];
    const hash = sourceHash(primaryFile?.content || project.source || "");
    const testBadge = document.querySelector("#test-badge");
    const auditBadge = document.querySelector("#audit-badge");
    const testStale = document.querySelector("#test-stale");
    const auditStale = document.querySelector("#audit-stale");
    if (project.testResults) {
      const passed = project.testResults.status === "passed";
      const passedCount = Number(project.testResults.passedCount ?? 1);
      const failedCount = Number(project.testResults.failedCount ?? 1);
      testBadge.textContent = passed
        ? `${passedCount} passed`
        : `${failedCount} failed`;
      testBadge.className = `mode-badge ${passed ? "passed" : "failed"}`;
      testBadge.hidden = false;
    } else {
      testBadge.textContent = "";
      testBadge.className = "mode-badge";
      testBadge.hidden = true;
    }
    const findings = Array.isArray(project.auditFindings)
      ? project.auditFindings
      : [];
    const openCount = findings.filter(
      (finding) =>
        project.findingStatuses?.[finding.id] !== "dismissed" &&
        project.findingStatuses?.[finding.id] !== "fixed",
    ).length;
    auditBadge.textContent = openCount > 0 ? `${openCount} open` : "";
    auditBadge.hidden = openCount === 0;
    // Stale markers: results were produced for an older version of the code.
    if (testStale)
      testStale.hidden = !(
        project.testResults &&
        project.testSourceHash &&
        project.testSourceHash !== hash
      );
    if (auditStale)
      auditStale.hidden = !(
        project.auditFindings?.length &&
        project.auditSourceHash &&
        project.auditSourceHash !== hash
      );
    if (project.deployHistory?.length)
      document.querySelector("#deploy-badge").textContent =
        project.deployHistory[0].network || "deployed";
  }
  let draftRenderSeq = 0;
  function refreshDraftStatus() {
    if (!project) return;
    reconcileStaleGeneration(project);
    const seq = ++draftRenderSeq;
    const stageContent = document.querySelector("#stage-content");
    if (!stageContent) return;
    let bar = stageContent.querySelector(".generation-status-bar");
    if (!project.generationDraft || project.generationDraft.status === "saved") {
      bar?.remove();
      return;
    }
    const draft = project.generationDraft;
    if (!bar) {
      bar = document.createElement("div");
      bar.className = "generation-status-bar";
      bar.setAttribute("role", "status");
      stageContent.prepend(bar);
    }
    const partialEntries = Object.entries(draft.files || {}).filter(([p, c]) => p && typeof c === "string" && c.trim().length > 0);
    const errReason = draft.error?.message ? `: ${draft.error.message}` : "";
    const labels = {
      generating: "Generating draft…",
      completed: "Saving draft…",
      saving: "Saving draft…",
      cancelled: partialEntries.length
        ? `Cancelled — ${partialEntries.length} partial file${partialEntries.length === 1 ? "" : "s"} kept`
        : "Generation cancelled",
      failed: partialEntries.length
        ? `Failed${errReason} — ${partialEntries.length} partial file${partialEntries.length === 1 ? "" : "s"} kept`
        : `Generation failed${errReason}`,
    };
    bar.replaceChildren();
    const label = document.createElement("strong");
    label.className = "generation-status-text";
    label.textContent = labels[draft.status] || draft.status;
    const actions = document.createElement("div");
    actions.className = "generation-status-actions";
    if (draft.status === "generating") {
      const cancel = document.createElement("button");
      cancel.type = "button";
      cancel.className = "button button-secondary button-small";
      cancel.textContent = "Cancel";
      cancel.onclick = () => {
        window.__gooseyardCancelGeneration?.();
        cancelGeneration(project);
        refreshDraftStatus();
      };
      actions.append(cancel);
    }
    if (["cancelled", "failed"].includes(draft.status)) {
      const continuation = getContinuationPayload(project);
      if (continuation) {
        const continueWrap = document.createElement("div");
        continueWrap.className = "generation-continue-controls";
        const providerSelect = document.createElement("select");
        providerSelect.className = "form-control generation-provider-select";
        providerSelect.setAttribute("aria-label", "Provider to continue generation");
        const modelInput = document.createElement("input");
        modelInput.type = "text";
        modelInput.className = "form-control generation-model-input";
        modelInput.setAttribute("aria-label", "Model for continuation");
        modelInput.placeholder = "Model";
        const keyInput = document.createElement("input");
        keyInput.type = "password";
        keyInput.className = "form-control generation-key-input";
        keyInput.setAttribute("aria-label", "Session API key");
        keyInput.placeholder = "API key (session)";
        keyInput.hidden = true;
        const continueBtn = document.createElement("button");
        continueBtn.type = "button";
        continueBtn.className = "button button-primary button-small";
        continueBtn.textContent = "Continue";
        continueWrap.append(providerSelect, modelInput, keyInput, continueBtn);
        actions.append(continueWrap);

        providers.bindProviderPicker({
          selectEl: providerSelect,
          modelInput,
          keyInput,
          preferredId: continuation.providerId,
          preferredModel: continuation.model,
          isAlive: () => seq === draftRenderSeq && continueWrap.isConnected,
          onEmpty: () => {
            providerSelect.hidden = true;
            modelInput.hidden = true;
            continueBtn.textContent = "Add provider to continue";
            continueBtn.onclick = () => openSettingsDrawer("providers");
          },
        }).then((picker) => {
          if (seq !== draftRenderSeq || !continueWrap.isConnected || !picker.hasProviders()) return;
          continueBtn.onclick = async () => {
            const creds = await picker.resolveCredentials();
            if (!creds) return openSettingsDrawer("providers");
            if (creds.needsKey) {
              keyInput.hidden = false;
              keyInput.focus();
              window.dispatchEvent(new CustomEvent("gooseyard:toast", { detail: "Enter an API key to continue with this provider." }));
              return;
            }
            await setActiveStage("create");
            window.dispatchEvent(
              new CustomEvent("gooseyard:continue-generation", { detail: { ...continuation, ...creds } }),
            );
          };
        }).catch(() => {});
      }
      if (partialEntries.length > 0) {
        const savePartial = document.createElement("button");
        savePartial.type = "button";
        savePartial.className = "button button-secondary button-small";
        savePartial.textContent = "Save partial";
        savePartial.onclick = async () => {
          try {
            await saveDraftAtomically(
              project,
              partialEntries.map(([path, content]) => ({ op: "create", path, content, reason: "Recovered partial draft" })),
              draft.requestId,
              { allowPartial: true },
            );
            refreshDraftStatus();
            await setActiveStage("create");
            window.dispatchEvent(new CustomEvent("gooseyard:toast", { detail: "Partial draft saved to workspace." }));
          } catch (err) {
            window.dispatchEvent(new CustomEvent("gooseyard:toast", { detail: err?.message || "Could not save partial draft." }));
          }
        };
        actions.append(savePartial);
      }
      const discard = document.createElement("button");
      discard.type = "button";
      discard.className = "button button-secondary button-small";
      discard.textContent = partialEntries.length > 0 ? "Discard draft" : "Dismiss";
      discard.onclick = () => {
        discardDraft(project);
        storage.projects.save(project).catch(() => {});
        refreshDraftStatus();
      };
      const retry = document.createElement("button");
      retry.type = "button";
      retry.className = "button button-secondary button-small";
      retry.textContent = "Retry fresh";
      retry.onclick = () => {
        discardDraft(project);
        storage.projects.save(project).catch(() => {});
        refreshDraftStatus();
        window.dispatchEvent(new CustomEvent("gooseyard:open-generate"));
      };
      actions.append(discard, retry);
    }
    bar.append(label, actions);
  }
  refreshModeState();
  refreshDraftStatus();
  window.addEventListener("gooseyard:draft-changed", refreshDraftStatus, { signal: listenerSignal });
  window.addEventListener(
    "gooseyard:source-changed",
    refreshModeState,
    { signal: listenerSignal },
  );

  const shell = document.querySelector("#workspace-shell");
  const sidebarEl = document.querySelector("#workspace-sidebar");
  bindResizableHandles({
    root: shell,
    storageKey: "workspace.layout",
    initialState: { sidebarWidth: null },
    signal: listenerSignal,
    captureSnapshot: () => ({
      shellWidth: shell.clientWidth,
      sidebarWidth: sidebarEl.getBoundingClientRect().width,
    }),
    applyState: (layoutState) => {
      setCssPx(shell, "--workspace-sidebar-width", layoutState.sidebarWidth);
    },
    specs: {
      "sidebar-width": {
        axis: "x",
        reset: (layoutState) => { layoutState.sidebarWidth = null; },
        update: (layoutState, snap, dx) => {
          layoutState.sidebarWidth = clampSize(snap.sidebarWidth + dx, 170, Math.max(220, snap.shellWidth - 480));
        },
      },
    },
  });

  const resultsDock = document.querySelector("#results-dock");
  const resizeHandle = document.querySelector("#results-dock-resize");
  const resizeWidthHandle = document.querySelector("#results-dock-resize-width");
  storage
    .get("workspace.resultsDock", {
      position: "right",
      width: 360,
      height: 280,
    })
    .then((saved) => {
      const config = saved || {};
      resultsDock.classList.remove("right", "bottom");
      resultsDock.classList.add(
        config.position === "bottom" ? "bottom" : "right",
      );
      resultsDock.style.width = `${config.width || 360}px`;
      resultsDock.style.height = `${config.height || 280}px`;
    });
  const saveDockConfig = () =>
    storage.set("workspace.resultsDock", {
      position: resultsDock.classList.contains("bottom") ? "bottom" : "right",
      width: resultsDock.offsetWidth,
      height: resultsDock.offsetHeight,
    });
  const resetDockSize = async () => {
    resultsDock.style.width = "360px";
    resultsDock.style.height = "280px";
    await saveDockConfig();
  };
  resizeHandle.addEventListener("dblclick", resetDockSize);
  resizeWidthHandle?.addEventListener("dblclick", resetDockSize);
  let resizing = false;
  resizeHandle.addEventListener("pointerdown", (event) => {
    resizing = true;
    resizeHandle.setPointerCapture(event.pointerId);
  });
  resizeHandle.addEventListener("pointermove", (event) => {
    if (!resizing) return;
    resultsDock.style.height = `${clampSize(window.innerHeight - event.clientY - 38, 160, window.innerHeight - 100)}px`;
  });
  resizeHandle.addEventListener("pointerup", async (event) => {
    if (!resizing) return;
    resizing = false;
    resizeHandle.releasePointerCapture(event.pointerId);
    await saveDockConfig();
  });
  let resizingWidth = false;
  let dockStartX = 0;
  let dockStartW = 360;
  resizeWidthHandle?.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    resizingWidth = true;
    dockStartX = event.clientX;
    dockStartW = resultsDock.getBoundingClientRect().width || 360;
    resizeWidthHandle.classList.add("is-active");
    resizeWidthHandle.setPointerCapture(event.pointerId);
  });
  resizeWidthHandle?.addEventListener("pointermove", (event) => {
    if (!resizingWidth) return;
    resultsDock.style.width = `${clampSize(dockStartW - (event.clientX - dockStartX), 240, window.innerWidth - 260)}px`;
  });
  resizeWidthHandle?.addEventListener("pointerup", async (event) => {
    if (!resizingWidth) return;
    resizingWidth = false;
    resizeWidthHandle.classList.remove("is-active");
    try { resizeWidthHandle.releasePointerCapture(event.pointerId); } catch (_error) {}
    await saveDockConfig();
  });

  function renderEmptyWorkspace() {
    project = null;
    renderSidebarProjects();
    title.textContent = "No projects";
    document.title = "Gooseyard";
    const primaryHost = document.querySelector("#mode-primary-action");
    if (primaryHost) primaryHost.innerHTML = "";
    document.querySelectorAll(".stage-tab").forEach((tab) => {
      tab.classList.remove("active");
      tab.disabled = true;
    });
    const testBadge = document.querySelector("#test-badge");
    const auditBadge = document.querySelector("#audit-badge");
    const testStale = document.querySelector("#test-stale");
    const auditStale = document.querySelector("#audit-stale");
    const deployBadge = document.querySelector("#deploy-badge");
    if (testBadge) testBadge.hidden = true;
    if (auditBadge) auditBadge.hidden = true;
    if (testStale) testStale.hidden = true;
    if (auditStale) auditStale.hidden = true;
    if (deployBadge) deployBadge.textContent = "not deployed";
    if (resultsDock) resultsDock.hidden = true;
    const stageContent = document.querySelector("#stage-content");
    if (!stageContent) return;
    stageContent.innerHTML = `
      <div class="workspace-empty-state">
        <div class="empty-icon" aria-hidden="true">◇</div>
        <h3>No projects in workspace</h3>
        <p>Create a new project to start generating, testing, auditing, and deploying Gno smart contracts.</p>
        <button id="empty-create-project" class="button button-primary" type="button">New project</button>
      </div>
    `;
    stageContent.querySelector("#empty-create-project")?.addEventListener("click", async () => {
      await storage.set("workspace.empty", false);
      const next = createProject("Goose");
      projects.push(next);
      await storage.projects.save(next).catch(() => {});
      navigate(`/app/project/${encodeURIComponent(next.id)}`);
    });
  }

  if (project) {
    setActiveStage(project.stage || "create");
    storage.set("activity.lastProjectId", project.id);
  } else {
    renderEmptyWorkspace();
  }

  storage.get("workspace.sidebarCollapsed", false).then((collapsed) => {
    shell.classList.toggle("sidebar-collapsed", Boolean(collapsed));
  });
  document
    .querySelector("#toggle-sidebar")
    .addEventListener("click", async () => {
      const collapsed = !shell.classList.contains("sidebar-collapsed");
      shell.classList.toggle("sidebar-collapsed", collapsed);
      await storage.set("workspace.sidebarCollapsed", collapsed);
    });
  document
    .querySelector("#open-sidebar")
    .addEventListener("click", () =>
      document.querySelector("#workspace-sidebar").classList.add("open"),
    );

  function renameProject(target, targetElement) {
    const sidebarLabel = document.querySelector(
      `.project-item[data-project-id="${CSS.escape(target.id)}"] .project-name`,
    );
    const editTarget = targetElement || (target.id === project.id ? title : sidebarLabel);
    if (!editTarget) return;
    startInlineEdit({
      target: editTarget,
      initialValue: target.name,
      ariaLabel: "Rename project",
      onCommit: async (nextName) => {
        target.name = nextName;
        target.updatedAt = Date.now();
        await storage.projects.save(target).catch(() => {});
        if (target.id === project?.id) {
          title.textContent = target.name;
          document.title = `${target.name} — Gooseyard`;
        }
        renderSidebarProjects();
        return true;
      },
    });
  }

  async function deleteProject(target) {
    const confirmed = await openConfirmDialog({
      title: "Delete project",
      message: `Delete “${target.name}”? You can undo this from the notification immediately after deleting.`,
      confirmLabel: "Delete",
      cancelLabel: "Cancel",
      tone: "danger",
    });
    if (!confirmed) return;

    const snapshot = JSON.parse(JSON.stringify(target));
    await storage.projects.delete(target.id);
    const { remaining, deletedWasActive, nextActiveProject } = removeProjectFromList(
      projects,
      target.id,
      project?.id,
    );
    projects = remaining;

    if (remaining.length === 0) {
      await storage.set("workspace.empty", true);
      if (window.location.hash !== "#/app") {
        try { window.history.replaceState(null, "", "#/app"); } catch {}
      }
      renderEmptyWorkspace();
    } else if (deletedWasActive && nextActiveProject) {
      await storage.set("workspace.empty", false);
      const nextPath = `/app/project/${encodeURIComponent(nextActiveProject.id)}`;
      if (window.location.hash === `#${nextPath}`) {
        renderWorkspace(app, nextActiveProject.id);
      } else {
        navigate(nextPath);
      }
    } else {
      renderSidebarProjects();
    }

    showUndoToast(`Deleted “${target.name}”`, async () => {
      await storage.set("workspace.empty", false);
      await storage.projects.save(snapshot).catch(() => {});
      if (deletedWasActive || !project) {
        navigate(`/app/project/${encodeURIComponent(snapshot.id)}`);
      } else {
        if (!projects.some((item) => item.id === snapshot.id)) projects.push(snapshot);
        renderSidebarProjects();
      }
    });
  }

  function showUndoToast(message, onUndo) {
    const toastRegion = document.querySelector("#toast-region");
    if (!toastRegion) return;
    let undone = false;
    const toast = document.createElement("div");
    toast.className = "toast project-delete-toast";
    toast.textContent = message;
    const undo = document.createElement("button");
    undo.type = "button";
    undo.textContent = "Undo";
    const dismiss = () => {
      window.clearTimeout(timer);
      toast.remove();
      if (!toastRegion.children.length && typeof toastRegion.hidePopover === "function") {
        try { if (toastRegion.matches(":popover-open")) toastRegion.hidePopover(); } catch {}
      }
    };
    undo.addEventListener("click", async () => {
      if (undone) return;
      undone = true;
      dismiss();
      await onUndo();
    });
    toast.appendChild(undo);
    toastRegion.appendChild(toast);
    if (typeof toastRegion.showPopover === "function") {
      try { if (!toastRegion.matches(":popover-open")) toastRegion.showPopover(); } catch {}
    }
    const timer = window.setTimeout(dismiss, 10000);
  }

  // Every Generate affordance (header action, Ctrl+K, explorer empty state)
  // opens the same dialog and runs generation on submit.
  async function openGenerateModal() {
    if (!project) return;
    reconcileStaleGeneration(project);
    if (isGenerationActive(project)) {
      window.dispatchEvent(new CustomEvent("gooseyard:toast", { detail: "Generation is already running — wait or cancel it before injecting a new prompt." }));
      return;
    }
    openPromptModal(project, async (options) => {
      reconcileStaleGeneration(project);
      if (isGenerationActive(project)) {
        throw new Error("Generation is already running — wait or cancel it before starting a new prompt.");
      }
      project.prompt = options.prompt;
      await storage.projects.save(project);
      if (
        !document
          .querySelector('.stage-tab[data-stage="create"]')
          ?.classList.contains("active")
      ) {
        await setActiveStage("create");
      }
      window.dispatchEvent(
        new CustomEvent("gooseyard:generate-from-prompt", { detail: options }),
      );
    });
  }
  window.addEventListener("gooseyard:open-generate", () => openGenerateModal(), {
    signal: listenerSignal,
  });

  async function setActiveStage(stage) {
    document
      .querySelectorAll(".stage-tab")
      .forEach((tab) =>
        tab.classList.toggle("active", tab.dataset.stage === stage),
      );
    const stageContent = document.querySelector("#stage-content");
    const primaryHost = document.querySelector("#mode-primary-action");
    if (stage === "deploy") {
      primaryHost.innerHTML = "";
    } else {
      const primaryText =
        stage === "create"
          ? "Generate"
          : stage === "test"
            ? "Run tests"
            : "Run audit";
      primaryHost.innerHTML = `<button id="mode-primary" class="button button-primary mode-primary-action-button" type="button">${primaryText}</button>`;
      primaryHost.querySelector("#mode-primary").addEventListener("click", () => {
        if (stage === "create") {
          openGenerateModal();
          return;
        }
        const targetId = stage === "test" ? "run-tests" : "run-audit";
        document.querySelector(`#${targetId}`)?.click();
      });
    }
    if (stage === "create") {
      await renderCreate(stageContent, project);
      return;
    }
    if (stage === "test") {
      renderTest(stageContent, project);
      return;
    }
    if (stage === "audit") {
      renderAudit(stageContent, project);
      return;
    }
    if (stage === "deploy") {
      renderDeploy(stageContent, project);
      return;
    }
    const placeholder = document.createElement("div");
    placeholder.className = "stage-placeholder";
    const eyebrow = document.createElement("div");
    eyebrow.className = "eyebrow";
    eyebrow.append(document.createElement("span"), document.createTextNode(` ${stage}`));
    const h2 = document.createElement("h2");
    h2.textContent = `${stage.charAt(0).toUpperCase()}${stage.slice(1)} stage`;
    const p = document.createElement("p");
    p.textContent = "This stage is coming in the next build step.";
    placeholder.append(eyebrow, h2, p);
    stageContent.replaceChildren(placeholder);
  }
}

function renderProjectList(projects, activeId, handlers = {}) {
  const list = document.querySelector("#project-list");
  list.innerHTML = "";
  let sidebarMenuController = null;
  const closeSidebarProjectMenu = () => {
    sidebarMenuController?.abort();
    sidebarMenuController = null;
    document.querySelector("#sidebar-project-menu")?.remove();
  };

  function openSidebarProjectMenu(event, project, nameEl) {
    event.preventDefault();
    event.stopPropagation();
    closeSidebarProjectMenu();
    sidebarMenuController = new AbortController();
    const menu = document.createElement("div");
    menu.id = "sidebar-project-menu";
    menu.className = "context-menu";
    menu.setAttribute("role", "menu");

    const undoBtn = document.createElement("button");
    undoBtn.type = "button";
    undoBtn.setAttribute("role", "menuitem");
    undoBtn.textContent = "Undo last AI change";
    undoBtn.addEventListener("click", () => {
      closeSidebarProjectMenu();
      handlers.onUndoAI?.(project);
    });

    const renameBtn = document.createElement("button");
    renameBtn.type = "button";
    renameBtn.setAttribute("role", "menuitem");
    renameBtn.textContent = "Rename project";
    renameBtn.addEventListener("click", () => {
      closeSidebarProjectMenu();
      handlers.onRename?.(project, nameEl);
    });

    const deleteBtn = document.createElement("button");
    deleteBtn.type = "button";
    deleteBtn.setAttribute("role", "menuitem");
    deleteBtn.className = "danger";
    deleteBtn.textContent = "Delete project";
    deleteBtn.addEventListener("click", () => {
      closeSidebarProjectMenu();
      handlers.onDelete?.(project);
    });

    menu.append(undoBtn, renameBtn, deleteBtn);
    document.body.append(menu);
    const rect = event.currentTarget.getBoundingClientRect();
    menu.style.left = `${Math.min(rect.right, window.innerWidth - 180)}px`;
    menu.style.top = `${Math.min(rect.bottom + 4, window.innerHeight - 160)}px`;

    window.setTimeout(() => {
      if (!menu.isConnected) return;
      document.addEventListener(
        "pointerdown",
        (pointerEvent) => {
          if (!menu.contains(pointerEvent.target)) closeSidebarProjectMenu();
        },
        { signal: sidebarMenuController.signal },
      );
    }, 0);
    document.addEventListener(
      "keydown",
      (keyEvent) => {
        if (keyEvent.key === "Escape") closeSidebarProjectMenu();
      },
      { signal: sidebarMenuController.signal },
    );
  }

  projects.forEach((project) => {
    const link = document.createElement("a");
    link.className = `project-item${project.id === activeId ? " active" : ""}`;
    link.dataset.projectId = project.id;
    link.href = `#/app/project/${encodeURIComponent(project.id)}`;
    const dot = document.createElement("span");
    dot.className = "project-icon";
    const name = document.createElement("span");
    name.className = "project-name";
    name.textContent = project.name;
    const more = document.createElement("button");
    more.type = "button";
    more.className = "project-more";
    more.setAttribute("aria-label", `Actions for ${project.name}`);
    more.append(icon("more", 14));
    more.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      openSidebarProjectMenu(event, project, name);
    });
    link.addEventListener("dblclick", (event) => {
      if (event.target.closest(".project-more, .inline-rename-input")) return;
      event.preventDefault();
      handlers.onRename?.(project, name);
    });
    link.addEventListener("contextmenu", (event) => {
      openSidebarProjectMenu(event, project, name);
    });
    link.append(dot, name, more);
    list.appendChild(link);
  });
  const count = document.querySelector("#project-count");
  if (count) count.textContent = projects.length;
}

function openCommandPalette(projects = []) {
  const existing = document.querySelector("#command-palette");
  if (existing) {
    existing.remove();
    return;
  }

  const palette = document.createElement("div");
  palette.id = "command-palette";
  palette.className = "command-palette-backdrop";
  palette.innerHTML =
    '<div class="command-palette" role="dialog" aria-modal="true" aria-label="Command palette"><input id="command-input" type="search" placeholder="Search projects and commands…" aria-label="Search projects and commands" /><div id="command-results" class="command-results"></div></div>';
  document.body.appendChild(palette);

  const input = palette.querySelector("#command-input");
  const results = palette.querySelector("#command-results");

  function renderResults(query) {
    const normalized = query.trim().toLowerCase();
    results.innerHTML = "";
    const commands = [
      { label: "Open settings", action: "settings" },
      { label: "Open full settings page", path: "#/settings" },
      { label: "Open Create stage", action: "create" },
      { label: "Open Test stage", action: "test" },
      { label: "Open Audit stage", action: "audit" },
      { label: "Open Deploy stage", action: "deploy" },
      ...projects.map((project) => ({
        label: project.name,
        path: `#/app/project/${encodeURIComponent(project.id)}`,
      })),
    ].filter((item) => item.label.toLowerCase().includes(normalized));

    if (commands.length === 0) {
      results.innerHTML = '<div class="command-empty">No results</div>';
      return;
    }

    commands.forEach((command) => {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = command.label;
      button.addEventListener("click", () => {
        palette.remove();
        recordCommandHistory(command.label);
        if (command.path) navigate(command.path.slice(1));
        if (command.action === "settings") {
          openSettingsDrawer({ trigger: document.querySelector("#workspace-settings") });
        } else if (command.action) {
          document
            .querySelector(`.stage-tab[data-stage="${command.action}"]`)
            ?.click();
        }
      });
      results.appendChild(button);
    });
  }

  renderResults("");
  input.addEventListener("input", () => renderResults(input.value));
  input.focus();
  palette.addEventListener("click", (event) => {
    if (event.target === palette) palette.remove();
  });
}

function recordCommandHistory(label) {
  storage
    .get("activity.commandHistory", [])
    .then((history) => {
      const next = [label, ...(Array.isArray(history) ? history : [])]
        .filter((item, index, all) => all.indexOf(item) === index)
        .slice(0, 10);
      return storage.set("activity.commandHistory", next);
    })
    .catch(() => {});
}

const commandMenuKey = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl";
const commandMenu = document.querySelector("#command-menu");
if (commandMenu) {
  const kbd = commandMenu.querySelector("kbd");
  if (kbd) kbd.textContent = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘⇧P" : "Ctrl+Shift+P";
  commandMenu.title = `Command menu (${commandMenuKey}+Shift+P)`;
}
