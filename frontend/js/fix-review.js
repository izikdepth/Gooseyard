// Accessible native modal for generating, regenerating, and reviewing AI fixes on a file.
import { requestContractFix } from "./api.js";
import { bindProviderPicker } from "./providers.js";
import * as storage from "./storage.js";
import { primaryContractFile, syncLegacySource } from "./files/model.js";
import { openSettingsDrawer } from "./views/settings.js";
import { enableLightDismiss } from "./ui/confirm-dialog.js";
import { icon } from "./icons.js";

export function extractAffectedRegion(fullSource, { line = 0, finding = null, testFailure = "" } = {}) {
  const sourceText = String(fullSource ?? "");
  const lines = [];
  let cursor = 0;
  for (const part of sourceText.split("\n")) {
    const startOffset = cursor;
    const cleanText = part.endsWith("\r") ? part.slice(0, -1) : part;
    const endOffset = startOffset + part.length;
    lines.push({ text: cleanText, startOffset, endOffset });
    cursor = endOffset + 1;
  }
  if (!lines.length) {
    return { startLine: 1, endLine: 1, startOffset: 0, endOffset: 0, snippet: "", isFullFile: true };
  }

  const fullRegion = () => ({
    startLine: 1,
    endLine: lines.length,
    startOffset: 0,
    endOffset: sourceText.length,
    snippet: sourceText,
    isFullFile: true,
  });

  let targetLine = Number(line) || Number(finding?.line) || 0;
  if (targetLine <= 0 && testFailure) {
    const match = String(testFailure).match(/(?:^|[\s(])[^\s:]+\.gno:(\d+)(?::\d+)?\b|:(\d+)(?::\d+)?:/);
    if (match) targetLine = Number(match[1] || match[2]) || 0;
  }
  if (targetLine <= 0 && finding) {
    const explicitFn = String(finding.function || "").trim() ||
      (String(finding.title || "").match(/\(([A-Za-z_][A-Za-z0-9_]*)\)/)?.[1] || "");
    if (explicitFn) {
      const fnPat = new RegExp(`^func\\s+(?:\\([^)]+\\)\\s+)?${explicitFn}\\b`);
      for (let i = 0; i < lines.length; i++) {
        if (fnPat.test(lines[i].text)) {
          targetLine = i + 1;
          break;
        }
      }
    }
    if (targetLine <= 0) {
      const haystack = `${finding.title || ""} ${finding.description || ""} ${finding.suggested_fix || ""}`;
      for (let i = 0; i < lines.length; i++) {
        const decl = lines[i].text.match(/^(?:func\s+(?:\([^)]+\)\s+)?|type\s+)([A-Za-z_][A-Za-z0-9_]*)\b/);
        if (decl && new RegExp(`\\b${decl[1]}\\b`).test(haystack)) {
          targetLine = i + 1;
          break;
        }
      }
    }
    if (targetLine <= 0 && /access|control|mutat|overflow|coin|send|admin|owner|auth/i.test(`${finding.title || ""} ${finding.description || ""}`)) {
      for (let i = 0; i < lines.length; i++) {
        const decl = lines[i].text.match(/^func\s+(?:\([^)]+\)\s+)?([A-Z][A-Za-z0-9_]*)\b/);
        if (decl && !/^(Read|Get|View|Render|Is|Has|List|Info|Count|Owner|Admin)/.test(decl[1])) {
          targetLine = i + 1;
          break;
        }
      }
    }
  }
  if (targetLine <= 0 || targetLine > lines.length) {
    return fullRegion();
  }

  const targetIdx = targetLine - 1;
  let startIdx = -1;
  let endIdx = -1;

  for (let i = 0; i < lines.length; i++) {
    if (!/^(?:func|type|const|var)\b/.test(lines[i].text)) continue;
    let depth = 0;
    let sawOpenBrace = false;
    let blockEnd = i;
    for (let j = i; j < lines.length; j++) {
      if (j > i && !sawOpenBrace && /^(?:func|type|const|var)\b/.test(lines[j].text)) {
        blockEnd = j - 1;
        break;
      }
      const lineText = lines[j].text.replace(/\/\/.*$/, "");
      for (const ch of lineText) {
        if (ch === "{") {
          depth++;
          sawOpenBrace = true;
        } else if (ch === "}") {
          depth = Math.max(0, depth - 1);
        }
      }
      blockEnd = j;
      if (sawOpenBrace && depth === 0) break;
    }
    if (targetIdx >= i && targetIdx <= blockEnd) {
      startIdx = i;
      endIdx = blockEnd;
      break;
    }
    i = blockEnd;
  }

  if (startIdx >= 0 && (endIdx - startIdx + 1) <= 60) {
    let commentLookback = 0;
    while (startIdx > 0 && commentLookback < 3 && /^\s*\/\//.test(lines[startIdx - 1].text)) {
      startIdx--;
      commentLookback++;
    }
  } else {
    startIdx = Math.max(0, targetIdx - 8);
    endIdx = Math.min(lines.length - 1, targetIdx + 8);
  }

  if (startIdx === 0 && endIdx === lines.length - 1) {
    return fullRegion();
  }

  const startOffset = lines[startIdx].startOffset;
  const endOffset = lines[endIdx].endOffset;
  return {
    startLine: startIdx + 1,
    endLine: endIdx + 1,
    startOffset,
    endOffset,
    snippet: sourceText.slice(startOffset, endOffset),
    isFullFile: false,
  };
}

export function applyAffectedPatch(fullSource, region, editedSnippet) {
  const sourceText = String(fullSource ?? "");
  if (!region || region.isFullFile) {
    return String(editedSnippet ?? "");
  }
  let patch = String(editedSnippet ?? "");
  if (!/\r?\n$/.test(region.snippet)) {
    patch = patch.replace(/\r?\n$/, "");
  }
  return sourceText.slice(0, region.startOffset) + patch + sourceText.slice(region.endOffset);
}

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
        </div>
        <div id="fix-empty-provider" class="prompt-empty-provider" hidden><span id="fix-empty-provider-text">No AI provider key configured.</span><button id="fix-open-settings" class="text-button prompt-settings-link" type="button">Add provider key in Settings</button></div>
        <div class="fix-instruction-row">
          <div class="field-stack fix-instruction-field"><label for="fix-instruction">Instructions <span class="fix-optional">(optional)</span></label><input id="fix-instruction" class="form-control" type="text" placeholder="Describe the fix or ask another provider to refine this file…" /></div>
          <button id="regenerate-fix" class="button button-secondary" type="button">Regenerate</button>
        </div>
        <p id="fix-status" class="fix-review-status" role="status"></p>
      </div>
      <div id="fix-diff" class="diff-grid">
        <div class="diff-pane"><label id="fix-original-label" for="fix-original">Original</label><textarea id="fix-original" spellcheck="false" readonly></textarea></div>
        <div class="diff-pane"><label id="fix-proposed-label" for="fix-proposed">Proposed</label><textarea id="fix-proposed" spellcheck="false"></textarea></div>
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
  const emptyNotice = q("#fix-empty-provider");
  const emptyNoticeText = q("#fix-empty-provider-text");
  const instructionInput = q("#fix-instruction");
  const regenerateBtn = q("#regenerate-fix");
  const statusLine = q("#fix-status");
  const subtitle = q("#fix-review-subtitle");
  const originalLabel = q("#fix-original-label");
  const proposedLabel = q("#fix-proposed-label");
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
  let activeRegion = extractAffectedRegion(currentFileSource(), {
    line: finding?.line || 0,
    finding,
    testFailure,
  });

  const syncPaneLabels = (region) => {
    if (originalLabel) {
      originalLabel.textContent = region.isFullFile
        ? "Original (full file)"
        : `Original (Lines ${region.startLine}–${region.endLine})`;
    }
    if (proposedLabel) {
      proposedLabel.textContent = region.isFullFile
        ? "Proposed (editable)"
        : `Proposed (Lines ${region.startLine}–${region.endLine} · editable)`;
    }
  };

  async function runFixRequest() {
    const seq = ++runSeq;
    activeController?.abort();
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    activeController = controller;
    const fullSource = currentFileSource();
    const matchesTargetFinding = finding && (!finding.path || finding.path === activeFile?.path);
    activeRegion = extractAffectedRegion(fullSource, {
      line: matchesTargetFinding ? finding.line : 0,
      finding: matchesTargetFinding ? finding : null,
      testFailure,
    });
    syncPaneLabels(activeRegion);
    original.value = activeRegion.snippet;
    updateSubtitle();

    const creds = await picker?.resolveCredentials();
    const quickFixPreview = matchesTargetFinding ? String(finding?.suggested_fix_code || "").trim() : "";
    if (!creds || creds.needsKey) {
      if (activeController === controller) activeController = null;
      if (quickFixPreview) {
        proposed.value = quickFixPreview;
        setStatus("Suggested fix ready. Edit if needed or click Accept fix, or add a provider key in Settings to regenerate.", "success");
      } else {
        proposed.value = activeRegion.snippet;
        setStatus("Add a provider API key in Settings to generate a fix, or edit Proposed manually.", "error");
      }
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
        fullFile: fullSource,
        affectedCode: activeRegion.snippet,
        startLine: activeRegion.startLine,
        endLine: activeRegion.endLine,
        finding: matchesTargetFinding ? finding : null,
        testFailure: testFailure || "",
        instruction: instructionInput.value.trim(),
        ...creds,
      }, { signal: controller?.signal });
      if (seq !== runSeq || !dialog.isConnected) return;
      let nextProposed = typeof response.proposedSource === "string" ? response.proposedSource : activeRegion.snippet;
      if (
        !activeRegion.isFullFile &&
        !activeRegion.snippet.trimStart().startsWith("package ") &&
        nextProposed.trimStart().startsWith("package ")
      ) {
        const narrowed = extractAffectedRegion(nextProposed, {
          line: activeRegion.startLine,
          finding: matchesTargetFinding ? finding : null,
          testFailure,
        });
        if (!narrowed.isFullFile && narrowed.snippet.trim()) {
          nextProposed = narrowed.snippet;
        }
      }
      proposed.value = nextProposed;
      if (!proposed.value.trim() || proposed.value === activeRegion.snippet) {
        setStatus(
          response.explanation
            ? `${response.explanation} (No code edits returned; edit Proposed or click Regenerate.)`
            : "AI returned unchanged code; edit Proposed or click Regenerate with instructions.",
          "error",
        );
      } else {
        setStatus(response.explanation || "Fix ready. Edit Proposed if needed, then click Accept fix.", "success");
      }
    } catch (error) {
      if (error?.name === "AbortError" || seq !== runSeq || !dialog.isConnected) return;
      if (quickFixPreview) {
        proposed.value = quickFixPreview;
        setStatus(`AI request failed (${error.message || "unavailable"}); loaded instant AST quick-fix instead.`, "error");
      } else {
        setStatus(error.message || "Fix request failed.", "error");
        proposed.value = `No proposed change.\n\n${error.message}`;
      }
    } finally {
      if (activeController === controller) activeController = null;
      if (seq === runSeq && dialog.isConnected) {
        regenerateBtn.disabled = !picker?.hasProviders();
        syncAcceptState();
      }
    }
  }

  syncPaneLabels(activeRegion);
  original.value = activeRegion.snippet;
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
    const fullSource = currentFileSource();
    const matchesTargetFinding = finding && (!finding.path || finding.path === activeFile?.path);
    activeRegion = extractAffectedRegion(fullSource, {
      line: matchesTargetFinding ? finding.line : 0,
      finding: matchesTargetFinding ? finding : null,
      testFailure,
    });
    syncPaneLabels(activeRegion);
    original.value = activeRegion.snippet;
    proposed.value = activeRegion.snippet;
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
    const nextValue = applyAffectedPatch(currentFileSource(), activeRegion, proposed.value);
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
  const applyEmptyNotice = ({ reason } = {}) => {
    emptyNotice.hidden = false;
    regenerateBtn.disabled = true;
    if (emptyNoticeText) {
      emptyNoticeText.textContent = reason === "vault_locked"
        ? "Provider key vault is locked."
        : reason === "missing_keys"
          ? "No saved provider has an API key cached yet."
          : "No AI provider key configured.";
    }
  };
  picker = await bindProviderPicker({
    selectEl: providerSelect,
    modelInput,
    isAlive: () => dialog.isConnected,
    onEmpty: applyEmptyNotice,
  });
  emptyNotice.hidden = picker.hasProviders();
  regenerateBtn.disabled = !picker.hasProviders();

  const matchesInitialFinding = finding && (!finding.path || finding.path === activeFile?.path);
  const initialQuickFix = matchesInitialFinding ? String(finding?.suggested_fix_code || "").trim() : "";
  if (initialQuickFix) {
    proposed.value = initialQuickFix;
    setStatus("Suggested fix ready from audit. Edit if needed, then click Accept fix.", "success");
    syncAcceptState();
  } else if (picker.hasProviders()) {
    runFixRequest();
  } else {
    proposed.value = activeRegion.snippet;
    setStatus("Add a provider API key in Settings to generate a fix, or edit Proposed manually.", "error");
    syncAcceptState();
  }
}
