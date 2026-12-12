// Accessible native modal for generating, regenerating, and reviewing AI fixes on a file.
import { requestContractFix } from "./api.js";
import { bindProviderPicker } from "./providers.js";
import * as storage from "./storage.js";
import { primaryContractFile, syncLegacySource } from "./files/model.js";
import { openSettingsDrawer } from "./views/settings.js";
import { enableLightDismiss } from "./ui/confirm-dialog.js";
import { icon } from "./icons.js";

export async function openFixReview({
  project,
  source = null,
  file = null,
  finding = null,
  testFailure = "",
  instruction = "",
  onApplied = null,
}) {
  document.querySelector("dialog.fix-review-dialog")?.remove();
  const editableFiles = (project?.tree?.files || []).filter((entry) => typeof entry?.content === "string");
  let activeFile =
    (file && editableFiles.find((entry) => entry.path === file.path)) ||
    file ||
    primaryContractFile(project) ||
    editableFiles[0] ||
    null;

  const currentFileSource = () =>
    source && (!activeFile || activeFile === file) ? source.value : (activeFile?.content ?? project?.source ?? "");

  const dialog = document.createElement("dialog");
  dialog.className = "fix-review-dialog";
  dialog.setAttribute("closedby", "any");
  dialog.setAttribute("aria-labelledby", "fix-review-title");
  dialog.innerHTML = `
    <div class="fix-review">
      <header class="fix-review-header">
        <div><h1 id="fix-review-title">Fix with AI</h1><p id="fix-review-subtitle" class="fix-review-subtitle"></p></div>
        <button id="close-fix-review" class="icon-button" type="button" aria-label="Close proposed fix" title="Close (Esc)"></button>
      </header>
      <div class="fix-review-toolbar">
        <div class="fix-review-controls">
          <div id="fix-file-wrap" class="field-stack"><label for="fix-file">File</label><select id="fix-file" class="form-control"></select></div>
          <div class="field-stack"><label for="fix-provider">Provider</label><select id="fix-provider" class="form-control"></select></div>
          <div class="field-stack"><label for="fix-model">Model</label><input id="fix-model" class="form-control" type="text" placeholder="Provider default" /></div>
          <div id="fix-api-key-wrap" class="field-stack" hidden><label for="fix-api-key">API key <span>(session)</span></label><input id="fix-api-key" class="form-control" type="password" autocomplete="off" placeholder="Enter session key" /></div>
        </div>
        <div id="fix-empty-provider" class="prompt-empty-provider" hidden><span>No AI providers saved.</span><button id="fix-open-settings" class="text-button prompt-settings-link" type="button">Add a provider in Settings</button></div>
        <div class="fix-instruction-row">
          <div class="field-stack fix-instruction-field"><label for="fix-instruction">Instructions <span class="fix-optional">(optional)</span></label><input id="fix-instruction" class="form-control" type="text" placeholder="Describe the fix or ask another provider to refine this file…" /></div>
          <button id="regenerate-fix" class="button button-secondary" type="button">Regenerate</button>
        </div>
        <p id="fix-status" class="fix-review-status" role="status"></p>
      </div>
      <div id="fix-diff" class="diff-grid">
        <div class="diff-pane"><label for="fix-original">Original</label><textarea id="fix-original" spellcheck="false" readonly></textarea></div>
        <div class="diff-pane"><label for="fix-proposed">Proposed</label><textarea id="fix-proposed" spellcheck="false"></textarea></div>
      </div>
      <footer class="fix-review-actions"><button id="reject-fix" class="button button-secondary" type="button" autofocus>Reject</button><button id="accept-fix" class="button button-primary" type="button" disabled>Accept fix</button></footer>
    </div>
  `;
  document.body.append(dialog);
  dialog.querySelector("#close-fix-review").append(icon("close", 18));
  enableLightDismiss(dialog);

  const q = (sel) => dialog.querySelector(sel);
  const fileWrap = q("#fix-file-wrap");
  const fileSelect = q("#fix-file");
  const providerSelect = q("#fix-provider");
  const modelInput = q("#fix-model");
  const keyWrap = q("#fix-api-key-wrap");
  const keyInput = q("#fix-api-key");
  const emptyNotice = q("#fix-empty-provider");
  const instructionInput = q("#fix-instruction");
  const regenerateBtn = q("#regenerate-fix");
  const statusLine = q("#fix-status");
  const subtitle = q("#fix-review-subtitle");
  const original = q("#fix-original");
  const proposed = q("#fix-proposed");
  const acceptBtn = q("#accept-fix");
  instructionInput.value = instruction || "";

  fileWrap.hidden = !editableFiles.length;
  editableFiles.forEach((entry) => fileSelect.append(new Option(entry.path, entry.path)));
  if (activeFile?.path) fileSelect.value = activeFile.path;

  const setStatus = (text, tone = "") => {
    statusLine.textContent = text;
    statusLine.className = tone ? `fix-review-status ${tone}` : "fix-review-status";
  };
  const updateSubtitle = () => {
    const targetPath = activeFile?.path || "realm.gno";
    subtitle.textContent = finding?.title || finding?.description
      ? `${targetPath} · ${finding.title || finding.description}`
      : `${targetPath} · ${testFailure ? "Test/build failure fix" : "Code fix"}`;
  };
  const syncAcceptState = () => {
    const val = proposed.value;
    const waiting = val.startsWith("Waiting for ");
    const failed = val.startsWith("No proposed change.");
    const empty = !val.trim();
    const unchanged = val === original.value;
    const disabled = empty || unchanged || waiting || failed;
    acceptBtn.disabled = disabled;
    if (!disabled) {
      acceptBtn.title = "Apply proposed code to file";
    } else if (waiting) {
      acceptBtn.title = "Waiting for AI response before applying";
    } else if (failed || empty) {
      acceptBtn.title = "No proposed code available yet";
    } else {
      acceptBtn.title = "Edit Proposed or Regenerate so there is a change to apply";
    }
  };

  let runSeq = 0;
  let picker = null;
  let activeController = null;

  async function runFixRequest() {
    const seq = ++runSeq;
    activeController?.abort();
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    activeController = controller;
    const affectedCode = currentFileSource();
    original.value = affectedCode;
    updateSubtitle();

    const creds = await picker?.resolveCredentials();
    if (!creds) {
      if (activeController === controller) activeController = null;
      proposed.value = affectedCode;
      setStatus("Add an AI provider in Settings to generate fixes.", "error");
      syncAcceptState();
      return;
    }
    if (creds.needsKey) {
      if (activeController === controller) activeController = null;
      keyWrap.hidden = false;
      keyInput.focus();
      proposed.value = affectedCode;
      setStatus("Enter a session API key or pick another provider.", "error");
      syncAcceptState();
      return;
    }

    regenerateBtn.disabled = true;
    acceptBtn.disabled = true;
    setStatus(`Generating fix with ${creds.provider}${creds.model ? ` (${creds.model})` : ""}…`, "running");
    proposed.value = `Waiting for ${creds.provider}…`;
    syncAcceptState();

    try {
      const response = await requestContractFix({
        projectId: project.id,
        packagePath: project.packagePath || "",
        path: activeFile?.path || "realm.gno",
        fullFile: affectedCode,
        affectedCode,
        finding: finding || null,
        testFailure: testFailure || "",
        instruction: instructionInput.value.trim(),
        ...creds,
      }, { signal: controller?.signal });
      if (seq !== runSeq || !dialog.isConnected) return;
      proposed.value = typeof response.proposedSource === "string" ? response.proposedSource : affectedCode;
      if (!proposed.value.trim() || proposed.value === affectedCode) {
        setStatus(
          response.explanation
            ? `${response.explanation} (No code edits returned; edit Proposed or click Regenerate.)`
            : "AI returned unchanged code; edit Proposed or click Regenerate with instructions.",
          "error",
        );
      } else {
        setStatus(response.explanation || "Fix ready.", "success");
      }
    } catch (error) {
      if (error?.name === "AbortError" || seq !== runSeq || !dialog.isConnected) return;
      setStatus(error.message || "Fix request failed.", "error");
      proposed.value = `No proposed change.\n\n${error.message}`;
    } finally {
      if (activeController === controller) activeController = null;
      if (seq === runSeq && dialog.isConnected) {
        regenerateBtn.disabled = !picker?.hasProviders();
        syncAcceptState();
      }
    }
  }

  original.value = currentFileSource();
  updateSubtitle();

  const onProvidersChanged = () => {
    if (!dialog.isConnected || !picker) return;
    picker.refresh().then(async () => {
      const has = picker.hasProviders();
      emptyNotice.hidden = has;
      regenerateBtn.disabled = !has;
      const val = proposed.value;
      const needsFix = !val.trim() || val === original.value || val.startsWith("No proposed change.");
      if (has && !activeController && needsFix) {
        await runFixRequest();
      }
    }).catch(() => {});
  };
  const close = () => {
    activeController?.abort();
    activeController = null;
    if (typeof dialog.close === "function" && dialog.open) dialog.close();
    else {
      dialog.removeAttribute("open");
      dialog.remove();
    }
  };
  dialog.addEventListener("close", () => {
    activeController?.abort();
    activeController = null;
    window.removeEventListener("gooseyard:providers-changed", onProvidersChanged);
    dialog.returnValue = "";
    dialog.remove();
  });
  q("#close-fix-review").addEventListener("click", close);
  q("#reject-fix").addEventListener("click", close);
  q("#fix-open-settings").addEventListener("click", () => openSettingsDrawer("providers"));
  window.addEventListener("gooseyard:providers-changed", onProvidersChanged);

  fileSelect.addEventListener("change", () => {
    activeFile = editableFiles.find((entry) => entry.path === fileSelect.value) || activeFile;
    original.value = currentFileSource();
    proposed.value = original.value;
    updateSubtitle();
    setStatus("Switched target file. Click Regenerate to request a fix.");
    syncAcceptState();
  });
  proposed.addEventListener("input", syncAcceptState);
  regenerateBtn.addEventListener("click", runFixRequest);
  instructionInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); runFixRequest(); }
  });
  acceptBtn.addEventListener("click", async () => {
    if (acceptBtn.disabled) return;
    const nextValue = proposed.value;
    if (activeFile) {
      activeFile.content = nextValue;
      activeFile.modified = true;
      activeFile.updatedAt = Date.now();
    }
    syncLegacySource(project);
    project.updatedAt = Date.now();
    if (source && (!activeFile || activeFile === file)) {
      source.value = nextValue;
      source.dispatchEvent(new Event("input", { bubbles: true }));
    }
    if (finding) {
      project.findingStatuses = project.findingStatuses || {};
      project.findingStatuses[finding.id] = {
        status: "fixed",
        reason: "Fix applied via AI",
        updatedAt: Date.now(),
      };
    }
    await storage.projects.save(project).catch(() => {});
    window.dispatchEvent(new CustomEvent("gooseyard:source-changed", { detail: { project } }));
    onApplied?.(activeFile);
    close();
    window.dispatchEvent(new CustomEvent("gooseyard:toast", { detail: "Accepted change applied. Re-run tests and audit." }));
  });

  dialog.showModal();
  picker = await bindProviderPicker({
    selectEl: providerSelect,
    modelInput,
    keyInput,
    keyContainer: keyWrap,
    isAlive: () => dialog.isConnected,
    onEmpty: () => { emptyNotice.hidden = false; regenerateBtn.disabled = true; },
  });
  emptyNotice.hidden = picker.hasProviders();
  regenerateBtn.disabled = !picker.hasProviders();
  runFixRequest();
}
