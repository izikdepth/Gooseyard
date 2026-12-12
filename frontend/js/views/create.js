import { generateContractStream } from "../api.js?v=20261209-v41";
import {
  beginGeneration,
  appendDraft,
  setGenerationState,
  discardDraft,
  saveDraftAtomically,
  isGenerationActive,
  reconcileStaleGeneration,
  updateActiveGenerationController,
  clearActiveGeneration,
  buildContinuationPrompt,
} from "../generation-stream.js?v=20261209-v42";
import * as storage from "../storage.js";
import * as providers from "../providers.js?v=20261209-v41";
import { isBackendFailure, showBackendFailure } from "../backend-errors.js";
import { icon } from "../icons.js";
import { getNetwork } from "../config/networks.js";
import { slugName, resolveDeployPackagePath } from "../files/model.js";
import { bindResizableHandles, clampSize, setCssPx } from "../ui/resizable.js";
import * as wallet from "../wallet.js";
import { openQuickSearch } from "../files/search.js";
import { sourceHash } from "../source-state.js";

const sourceStateModule = { sourceHash };

function escapeText(value) {
  const div = document.createElement("div");
  div.textContent = value;
  return div.innerHTML;
}

// Re-render cleanup for the stage's window listeners.
let createController = null;

export function disposeCreate() {
  createController?.abort();
  createController = null;
}

export async function renderCreate(container, project) {
  createController?.abort();
  createController = new AbortController();
  const listenerSignal = createController.signal;
  container.innerHTML = `
    <div class="code-workspace" id="code-workspace">
      <aside class="view-rail" aria-label="Workspace views">
        <button data-view="files" class="view-rail-button active" title="Files" aria-label="Files"></button>
        <button data-view="search" class="view-rail-button" title="Search" aria-label="Search"></button>
        <button data-view="test" class="view-rail-button" title="Tests" aria-label="Tests"></button>
        <button data-view="audit" class="view-rail-button" title="Audit" aria-label="Audit"></button>
        <button data-view="deploy" class="view-rail-button" title="Deploy" aria-label="Deploy"></button>
        <div class="pane-resize-handle vertical right" data-resize="rail-width" role="separator" aria-orientation="vertical" aria-label="Resize workspace view rail" tabindex="0" title="Drag to resize; double-click to reset"></div>
      </aside>
      <aside id="explorer-panel" class="explorer-panel" aria-label="File explorer">
        <div class="panel-heading"><strong>Explorer</strong><button id="explorer-collapse" class="icon-button" aria-label="Collapse explorer">‹</button></div>
        <div id="explorer-host"></div>
        <div class="pane-resize-handle vertical right" data-resize="explorer-width" role="separator" aria-orientation="vertical" aria-label="Resize file explorer panel" tabindex="0" title="Drag to resize; double-click to reset"></div>
      </aside>
      <main class="code-center">
        <div class="breadcrumb-bar" id="breadcrumb-bar"></div>
        <div class="editor-tabs" role="tablist" aria-label="Open files"></div>
        <div class="monaco-host" id="monaco-host"></div>
        <aside id="workspace-console" class="workspace-console"></aside>
      </main>
    </div>`;

  const [
    modelModule,
    explorerModule,
    editorModule,
    consoleModule,
    tabsModule,
    aiModule,
    storageModule,
  ] = await Promise.all([
    import("../files/model.js?v=20261205-v12"),
    import("../files/explorer.js?v=20261209-v40"),
    import("../files/editor.js?v=20261209-v42"),
    import("../files/console.js?v=20261209-v42"),
    import("../files/tabs.js"),
    import("../files/ai-ops.js"),
    import("../storage.js"),
  ]);
  modelModule.ensureTree(project);
  const breadcrumb = container.querySelector("#breadcrumb-bar");
  if (!project.tree.files.length) {
    breadcrumb.textContent = "";
  } else if (!(project.tree.openTabs || []).length) {
    breadcrumb.textContent = "Select a file from the Explorer or press Ctrl/Cmd+P";
  }
  const consoleEl = container.querySelector("#workspace-console");
  const consolePanel = new consoleModule.WorkspaceConsole(consoleEl);
  consolePanel.mount();
  const consoleResize = document.createElement("div");
  consoleResize.className = "pane-resize-handle horizontal top";
  consoleResize.dataset.resize = "console-height";
  consoleResize.setAttribute("role", "separator");
  consoleResize.setAttribute("aria-orientation", "horizontal");
  consoleResize.setAttribute("aria-label", "Resize workspace console");
  consoleResize.tabIndex = 0;
  consoleResize.title = "Drag to resize; double-click to reset";
  consoleEl.prepend(consoleResize);

  const codeWorkspace = container.querySelector("#code-workspace");
  const codeCenter = container.querySelector(".code-center");
  const viewRail = container.querySelector(".view-rail");
  const explorerPanel = container.querySelector("#explorer-panel");
  let activeEditor = null;
  bindResizableHandles({
    root: codeWorkspace,
    storageKey: "create.layout",
    initialState: { railWidth: null, explorerWidth: null, consoleHeight: null },
    signal: listenerSignal,
    captureSnapshot: () => ({
      workspaceWidth: codeWorkspace.clientWidth,
      centerHeight: codeCenter.clientHeight,
      railWidth: viewRail.getBoundingClientRect().width,
      explorerWidth: explorerPanel.getBoundingClientRect().width,
      consoleHeight: consoleEl.getBoundingClientRect().height,
    }),
    applyState: (state) => {
      setCssPx(codeWorkspace, "--code-rail-width", state.railWidth);
      setCssPx(codeWorkspace, "--code-explorer-width", state.explorerWidth);
      setCssPx(codeCenter, "--code-console-height", state.consoleHeight);
      activeEditor?.editor?.layout?.();
      activeEditor?.diffEditor?.layout?.();
    },
    specs: {
      "rail-width": {
        axis: "x",
        reset: (state) => { state.railWidth = null; },
        update: (state, snap, dx) => {
          state.railWidth = clampSize(snap.railWidth + dx, 38, Math.min(120, Math.max(48, snap.workspaceWidth - 520)));
        },
      },
      "explorer-width": {
        axis: "x",
        reset: (state) => { state.explorerWidth = null; },
        update: (state, snap, dx) => {
          state.explorerWidth = clampSize(snap.explorerWidth + dx, 170, Math.max(240, snap.workspaceWidth - 380));
        },
      },
      "console-height": {
        axis: "y",
        reset: (state) => { state.consoleHeight = null; },
        update: (state, snap, _dx, dy) => {
          state.consoleHeight = clampSize(snap.consoleHeight - dy, 68, Math.max(180, snap.centerHeight - 160));
        },
      },
    },
  });
  const editor = new editorModule.ProjectEditor(
    container.querySelector(".code-center"),
    project,
  );
  activeEditor = editor;
  listenerSignal.addEventListener("abort", () => editor.dispose(), { once: true });
  const mountPromise = editor.mount().catch(() => {});
  const explorer = await explorerModule.renderExplorer(
    container.querySelector("#explorer-host"),
    project,
    editor,
    consolePanel,
  );
  tabsModule.bindEditorKeys(project, editor);

  // Persist typed edits (the editor only dispatches gooseyard:file-edited; nothing saved them before).
  let editSaveTimer = null;
  const flushEdits = () => {
    if (editSaveTimer === null) return;
    window.clearTimeout(editSaveTimer);
    editSaveTimer = null;
    if (project.generationDraft?.status === "generating") return;
    storage.projects.save(project).then(() => {
      window.dispatchEvent(new CustomEvent("gooseyard:source-changed"));
    }).catch(() => {});
  };
  window.addEventListener("gooseyard:file-edited", () => {
    window.clearTimeout(editSaveTimer);
    editSaveTimer = window.setTimeout(flushEdits, 600);
  }, { signal: listenerSignal });
  listenerSignal.addEventListener("abort", flushEdits, { once: true });

  if (!project.tree.files.length) {
    const host = container.querySelector(".monaco-host");
    host.innerHTML = `<section class="empty-project-panel"><h2>Start a contract</h2><p>Describe a Gno realm, or choose a template to begin.</p><label for="empty-project-prompt">Contract prompt</label><textarea id="empty-project-prompt" class="form-control empty-project-prompt" rows="4" placeholder="Describe the contract you want to build..."></textarea><div class="template-grid"><button type="button" class="template-chip" data-prompt="Create a Gno counter realm with increment, decrement, and read methods."><strong>Counter</strong><span>Stateful increment and decrement operations</span></button><button type="button" class="template-chip" data-prompt="Create a Gno token realm with balances and transfer methods."><strong>Token</strong><span>Balances and authenticated transfers</span></button><button type="button" class="template-chip" data-prompt="Create a simple Gno DAO realm with proposals and votes."><strong>Simple DAO</strong><span>Proposals and member voting state</span></button><button type="button" class="template-chip" data-prompt="Create a Gno escrow realm with deposit, release, and refund flows."><strong>Escrow realm</strong><span>Deposits with release and refund rules</span></button><button type="button" class="template-chip" data-prompt="Create a Gno faucet realm with per-address withdrawal limits."><strong>Faucet</strong><span>Limited address withdrawals</span></button><button type="button" class="template-chip" data-prompt="Create a Gno ticketing realm with mint and redeem methods."><strong>Ticketing</strong><span>Mint and redeem realm state</span></button></div></section>`;
    const emptyPrompt=host.querySelector("#empty-project-prompt");
    if(project.prompt)emptyPrompt.value=project.prompt;
    host.querySelectorAll("[data-prompt]").forEach(card=>card.addEventListener("click",()=>{
      emptyPrompt.value=card.dataset.prompt;
      project.prompt=card.dataset.prompt;
      emptyPrompt.focus();
    }));
    emptyPrompt.addEventListener("input",()=>{project.prompt=emptyPrompt.value});
  }

  const openTab = project.tree.openTabs?.[0]?.path;
  const firstFile = openTab
    ? project.tree.files.find((file) => file.path === openTab)
    : project.tree.files[0];
  if (firstFile) {
    editor.openFile(project, firstFile, true);
    editor.showFile(firstFile);
    if (!window.monaco) {
      const host = container.querySelector(".monaco-host");
      if (host) {
        const pre = document.createElement("pre");
        pre.className = "editor-boot-preview";
        pre.textContent = firstFile.content || "";
        host.replaceChildren(pre);
      }
      mountPromise.then(() => {
        if (!listenerSignal.aborted && editor.activeFile) {
          editor.showFile(editor.activeFile);
        }
      });
    }
  }

  container.querySelectorAll("[data-view]").forEach((button) =>
    button.addEventListener("click", () => {
      const view = button.dataset.view;
      container
        .querySelectorAll("[data-view]")
        .forEach((item) => item.classList.toggle("active", item === button));
      if (view === "search") openQuickSearch(project, editor);
      else if (view === "test")
        document.querySelector('.stage-tab[data-stage="test"]')?.click();
      else if (view === "audit")
        document.querySelector('.stage-tab[data-stage="audit"]')?.click();
      else if (view === "deploy")
        document.querySelector('.stage-tab[data-stage="deploy"]')?.click();
    }),
  );
  container
    .querySelector("#explorer-collapse")
    ?.addEventListener("click", () =>
      container
        .querySelector("#code-workspace")
        .classList.toggle("explorer-collapsed"),
    );

  async function runStreamGeneration(detail = {}, { isContinuation = false } = {}) {
    reconcileStaleGeneration(project);
    if (isGenerationActive(project)) {
      consolePanel.add("AI", "Generation is already running — wait for completion or cancel before starting another prompt.", "warning");
      window.dispatchEvent(new CustomEvent("gooseyard:toast", { detail: "Generation already running; cancel it before starting a new prompt." }));
      return;
    }
    let requestId = "";
    try {
      const allProviders = await providers.list();
      const active =
        (detail.providerId && allProviders.find((p) => p.id === detail.providerId)) ||
        (detail.provider && allProviders.find((p) => p.kind === detail.provider)) ||
        (await providers.getActive());
      const selectedKind = detail.provider || active?.kind || "claude";
      const selectedModel = detail.model || active?.modelId || "";
      const apiKey =
        detail.apiKey ||
        (active ? await providers.getKey(active.id) : "");
      if (!apiKey && !providers.isKeyOptionalProvider(selectedKind))
        throw new Error(
          "Enter an API key in AI provider settings for this request.",
        );
      consolePanel.add(
        "AI",
        isContinuation ? `Continuing interrupted task with ${selectedKind}…` : "Waiting for the AI provider…",
        "running",
      );

      const networkKey = await storage.get("settings.network", "testnet");
      const packagePath = resolveDeployPackagePath(
        project.packagePath,
        wallet.getState().address,
        project.name,
      );

      // Build context from saved files, overlaying partial draft files when continuing.
      const contextMap = new Map();
      for (const file of project.tree.files) {
        if (/\.(gno|md|toml|json|txt)$/i.test(file.path)) {
          contextMap.set(file.path, file.content);
        }
      }
      if (isContinuation && detail.partialFiles && typeof detail.partialFiles === "object") {
        for (const [path, content] of Object.entries(detail.partialFiles)) {
          if (path && typeof content === "string" && content.trim()) {
            contextMap.set(path, content);
          }
        }
      }
      const contextFiles = [...contextMap.entries()]
        .slice(0, 50)
        .map(([path, content]) => ({ path, content }));
      const hasFiles = contextFiles.length > 0;
      const context = hasFiles ? { files: contextFiles } : undefined;

      const activeTab = (project.tree.openTabs || []).find((tab) => tab.active);
      const activeFile = activeTab
        ? project.tree.files.find((file) => file.path === activeTab.path)
        : null;
      if (detail.selectedCode && editor.editor && activeFile) {
        const monacoSelection = editor.editor.getSelection();
        const model = editor.editor.getModel();
        if (monacoSelection && model && !monacoSelection.isEmpty()) {
          const selection = {
            path: activeFile.path,
            startLine: monacoSelection.startLineNumber,
            endLine: monacoSelection.endLineNumber,
            text: model.getValueInRange(monacoSelection),
          };
          if (context) context.selection = selection;
        }
      }

      if (detail.auditFindings && project.auditFindings?.length && context) {
        context.findings = project.auditFindings.slice(0, 50).map((finding, index) => ({
          id: finding.id || `finding-${index}`,
          severity: String(finding.severity || "info"),
          path: finding.path || activeFile?.path || contextFiles[0]?.path || "",
          startLine: Number(finding.line) || 0,
          endLine: Number(finding.line) || 0,
          message: finding.description || finding.title || "",
        }));
      }

      const originalGoal = detail.prompt || project.prompt || "";
      if (detail.prompt && !isContinuation) project.prompt = detail.prompt;
      const effectivePrompt = isContinuation
        ? buildContinuationPrompt({
            prompt: originalGoal,
            partialFiles: detail.partialFiles,
            activeFile: detail.activeFile,
            rawTail: detail.rawTail,
          })
        : originalGoal;

      requestId = crypto.randomUUID?.() || `${Date.now()}-${Math.random()}`;
      beginGeneration(project, requestId, {
        prompt: originalGoal,
        providerId: active?.id || detail.providerId || "",
        provider: selectedKind,
        model: selectedModel,
      });
      window.dispatchEvent(new CustomEvent("gooseyard:draft-changed", { detail: { project, draft: project.generationDraft } }));
      let finalResult = null;
      let streamError = null;
      let lastLoggedFile = "";
      let previewTimer = null;
      const flushLivePreview = () => {
        previewTimer = null;
        if (listenerSignal.aborted || project.generationDraft?.requestId !== requestId || project.generationDraft?.status !== "generating") return;
        const draft = project.generationDraft;
        const paths = Object.keys(draft.files || {});
        const targetPath = (draft.activeFile && draft.files[draft.activeFile] !== undefined)
          ? draft.activeFile
          : paths[paths.length - 1];
        if (!targetPath) return;
        if (breadcrumb) breadcrumb.textContent = `Live AI draft (read-only) · ${targetPath}`;
        editor.showPreview(targetPath, draft.files[targetPath]);
      };

      const failover = await providers.buildFailoverPayload({
        primaryId: active?.id,
        primaryKind: selectedKind,
        primaryModel: selectedModel,
        primaryKey: apiKey,
      });
      await generateContractStream({
        network: getNetwork(networkKey).chainId,
        name: project.name,
        package_path: packagePath,
        mode: hasFiles ? "edit" : "create",
        prompt: effectivePrompt,
        provider: selectedKind,
        api_key: apiKey,
        model: selectedModel,
        ...failover,
        ...(context ? { context } : {}),
      }, {
        onController: (controller) => {
          updateActiveGenerationController(project, requestId, controller);
          window.__gooseyardCancelGeneration = () => {
            if (!isGenerationActive(project) || project.generationDraft?.requestId !== requestId) return;
            controller.abort();
            setGenerationState(project, "cancelled", { code: "cancelled", message: "Generation cancelled. Partial draft kept; saved code unchanged." }, requestId);
          };
        },
        onStatus: (status) => {
          if (project.generationDraft?.requestId !== requestId) return;
          if (status?.reset_draft && project.generationDraft) {
            project.generationDraft.raw = "";
            project.generationDraft.files = {};
            project.generationDraft.activeFile = "";
            lastLoggedFile = "";
            window.dispatchEvent(new CustomEvent("gooseyard:draft-changed", { detail: { project, draft: project.generationDraft } }));
          }
          if (status?.message) {
            const level = status.phase === "switching" ? "warning" : "running";
            consolePanel.add("AI", status.message, level);
          }
        },
        onChunk: (chunk) => {
          const updated = appendDraft(project, { ...chunk, requestId });
          if (!updated) return;
          const activeStreamFile = updated.activeFile || chunk.file;
          if (activeStreamFile && activeStreamFile !== lastLoggedFile) {
            lastLoggedFile = activeStreamFile;
            consolePanel.add("AI Draft", `Streaming ${activeStreamFile}`, "running");
          }
          if (!previewTimer) {
            previewTimer = window.setTimeout(flushLivePreview, 60);
          }
        },
        onDone: (result) => {
          if (previewTimer) {
            clearTimeout(previewTimer);
            previewTimer = null;
          }
          if (project.generationDraft?.requestId !== requestId) return;
          finalResult = result;
          setGenerationState(project, "completed", null, requestId);
          window.dispatchEvent(new CustomEvent("gooseyard:draft-changed", { detail: { project, draft: project.generationDraft } }));
        },
        onError: (error) => {
          if (previewTimer) {
            clearTimeout(previewTimer);
            previewTimer = null;
          }
          if (project.generationDraft?.requestId !== requestId) return;
          streamError = error;
          setGenerationState(project, error.code === "cancelled" ? "cancelled" : "failed", error, requestId);
          consolePanel.add("AI", error.message || "Generation failed", "error");
          window.dispatchEvent(new CustomEvent("gooseyard:draft-changed", { detail: { project, draft: project.generationDraft } }));
        },
      });
      if (streamError) throw new Error(streamError.message);
      if (!finalResult) throw new Error("The generation stream ended without a completed result.");
      const result = finalResult;

      for (const warning of result.warnings || []) {
        consolePanel.add("AI", warning, "warning");
      }
      for (const diagnostic of result.diagnostics || []) {
        consolePanel.add(
          "Problems",
          `${diagnostic.path}:${diagnostic.line} ${diagnostic.message}`,
          diagnostic.severity === "error" ? "error" : "warning",
        );
      }
      if (result.package_path) project.packagePath = result.package_path;

      // Backend v2 operations use `op`; normalize to the client `action` shape.
      const operations = Array.isArray(result.operations) && result.operations.length
        ? result.operations.map((op) => ({
            action: op.op || op.action,
            path: op.path,
            newPath: op.newPath,
            content: op.content,
            reason: op.reason,
          }))
        : aiModule.adaptLegacyGeneration(result);
      if (!operations.length)
        throw new Error(
          "The AI returned no file operations. Try rephrasing the prompt.",
        );
      // Save only after the stream has completed and the full operation set
      // passed backend validation. The draft remains separate until this succeeds.
      try {
        setGenerationState(project, "saving", null, requestId);
        await saveDraftAtomically(project, operations.map((op) => ({
          op: op.action,
          path: op.path,
          newPath: op.newPath,
          content: op.content,
          reason: op.reason,
        })), requestId);
      } catch (saveError) {
        setGenerationState(project, "failed", { code: "save_failed", message: saveError.message }, requestId);
        throw saveError;
      }
      if (breadcrumb) breadcrumb.textContent = "";
      let firstOpenedContract = null;
      for (const op of operations) {
        consolePanel.add(
          "AI",
          `${op.action === "delete" ? "Deleted" : op.action === "rename" ? `Renamed ${op.path} → ${op.newPath}` : `Saved ${op.path}`}`,
          "success",
        );
        if ((op.action === "create" || op.action === "update") && !modelModule.isTestFile(op.path) && !/gnomod\.toml$/i.test(op.path)) {
          const file = project.tree.files.find(
            (entry) => entry.path === op.path,
          );
          if (file) {
            editor.openFile(project, file, true, { show: false });
            if (!firstOpenedContract) firstOpenedContract = file;
          }
        }
      }
      // Focus the primary smart contract file so test files stay separate in tests/.
      const focusTarget = firstOpenedContract || modelModule.primaryContractFile(project);
      if (focusTarget) {
        editor.openFile(project, focusTarget, true);
        editor.showFile(focusTarget);
      }
      // Expand contract folders so new contract code is visible while tests/ stays organized separately.
      const expanded = new Set(project.tree.expandedFolders || []);
      for (const op of operations) {
        if (op.path && op.path.includes("/") && !modelModule.isTestFile(op.path)) {
          let cur = "";
          for (const part of op.path.split("/").slice(0, -1)) {
            cur = cur ? `${cur}/${part}` : part;
            expanded.add(cur);
          }
        }
      }
      project.tree.expandedFolders = [...expanded];
      modelModule.syncLegacySource(project);
      editor.syncAfterTreeChange?.();
      explorer.render();

      // Show the planning-phase analysis in the console.
      if (result.analysis) {
        const { summarizeAnalysis } = await import("../auto-pipeline.js?v=20261209-v37");
        const summary = summarizeAnalysis(result.analysis);
        if (summary) consolePanel.add("Plan", summary, "info");
      }

      // Record the server-side auto-test result on the project.
      if (result.test) {
        const test = result.test;
        project.testResults = {
          status: test.status || "failed",
          command: test.command || "",
          output: test.output || "",
          error: test.error || "",
          ranAt: Date.now(),
        };
        project.testSourceHash = sourceStateModule.sourceHash(
          modelModule.primaryContractFile(project)?.content || "",
        );
        project.testRanAt = Date.now();
        project.updatedAt = Date.now();
        await storage.projects.save(project);
        const status = test.status === "passed" ? "success" : test.status === "unavailable" ? "warning" : "error";
        consolePanel.add(
          "Tests",
          `Auto-test: ${test.status}${test.status === "unavailable" ? " (install the gno toolchain for real results)" : ""}`,
          status,
        );
        window.dispatchEvent(new CustomEvent("gooseyard:source-changed"));
      }

      // Auto-audit with the same credentials the generation used.
      const { runAutoAudit } = await import("../auto-pipeline.js?v=20261209-v37");
      await runAutoAudit({
        project,
        consolePanel,
        provider: selectedKind,
        apiKey,
        model: selectedModel,
      });

      window.dispatchEvent(
        new CustomEvent("gooseyard:toast", {
          detail: "AI file operations applied; modified files require review.",
        }),
      );
    } catch (error) {
      if (requestId && project.generationDraft?.requestId === requestId) {
        const draft = project.generationDraft;
        const hasPartialFiles = Object.keys(draft.files || {}).length > 0;
        if (draft.status === "generating" || draft.status === "completed") {
          setGenerationState(
            project,
            error?.name === "AbortError" ? "cancelled" : "failed",
            { code: error?.code || "request_failed", message: error?.message || "Generation failed.", hasPartialFiles },
            requestId,
          );
          window.dispatchEvent(new CustomEvent("gooseyard:draft-changed", { detail: { project, draft: project.generationDraft } }));
        }
      }
      consolePanel.add("AI", error.message || "Generation failed.", "error");
    } finally {
      if (requestId) {
        clearActiveGeneration(project, requestId);
        if (!isGenerationActive(project)) {
          window.__gooseyardCancelGeneration = null;
        }
      }
    }
  }

  window.addEventListener(
    "gooseyard:generate-from-prompt",
    (event) => runStreamGeneration(event.detail, { isContinuation: false }),
    { signal: listenerSignal },
  );
  window.addEventListener(
    "gooseyard:continue-generation",
    (event) => runStreamGeneration(event.detail, { isContinuation: true }),
    { signal: listenerSignal },
  );

  window.addEventListener(
    "gooseyard:open-location",
    (event) => {
      const file = project.tree.files.find(
        (item) => item.path === event.detail.path,
      );
      if (file) {
        editor.openFile(project, file, true);
        editor.showFile(file);
        const line = Number(event.detail.line || 0);
        if (line > 0 && editor.editor) {
          editor.editor.revealLineInCenter?.(line);
          editor.editor.setPosition?.({ lineNumber: line, column: 1 });
          editor.editor.focus?.();
        }
      }
    },
    { signal: listenerSignal },
  );

  window.addEventListener(
    "gooseyard:quick-search",
    () => openQuickSearch(project, editor),
    { signal: listenerSignal },
  );

  window.addEventListener(
    "gooseyard:undo-ai",
    async () => {
      const reverted = await aiModule.undoLastAI(project);
      if (reverted) {
        editor.syncAfterTreeChange?.();
        explorer.render();
        const firstFile = editor.activeFile || project.tree.files[0];
        if (firstFile) editor.showFile(firstFile);
        consolePanel.add("Console", "Reverted the last AI change batch", "info");
        window.dispatchEvent(
          new CustomEvent("gooseyard:toast", { detail: "Last AI change undone" }),
        );
      } else {
        consolePanel.add("Console", "No AI change to undo", "warning");
      }
    },
    { signal: listenerSignal },
  );
  window.dispatchEvent(
    new CustomEvent("gooseyard:toast", {
      detail: project.tree.files.length
        ? "Project workspace ready"
        : "No files yet — use the AI prompt or create a file",
    }),
  );
  const railIcons={files:"files",search:"search",test:"test",audit:"audit",deploy:"deploy"};
  container.querySelectorAll("[data-view]").forEach(button=>button.append(icon(railIcons[button.dataset.view]||"files",18)));
  return;
}
