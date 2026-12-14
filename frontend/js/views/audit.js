import { chat, runStaticAudit } from "../api.js";
import { assertSavedCode } from "../generation-stream.js";
import { isBackendFailure, showBackendFailure } from "../backend-errors.js";
import * as storage from "../storage.js";
import * as providers from "../providers.js";
import { openFixReview, extractAffectedRegion, applyAffectedPatch } from "../fix-review.js";
import { openSettingsDrawer } from "./settings.js";
import { openPromptDialog } from "../ui/confirm-dialog.js";
import { ensureTree, isTestFile, primaryContractFile, syncLegacySource } from "../files/model.js";
import { bindResizableHandles, clampSize, setCssPx } from "../ui/resizable.js";

export function renderAudit(container, project) {
  ensureTree(project);
  syncLegacySource(project);
  const auditableFiles = [
    ...project.tree.files.filter((f) => /\.gno$/i.test(f.path) && !isTestFile(f.path)),
    ...project.tree.files.filter((f) => /\.gno$/i.test(f.path) && isTestFile(f.path)),
  ];
  let auditedFile = primaryContractFile(project) || auditableFiles[0] || null;

  container.innerHTML = `
    <div class="audit-layout">
      <section class="audit-editor-pane">
        <div class="audit-heading">
          <div><div class="eyebrow"><span></span> Audit</div><h2>Security review</h2></div>
          <div class="audit-heading-actions">
            <button id="export-audit-report" class="button button-secondary" type="button" hidden>Export report</button>
            <button id="run-audit" class="button button-primary" type="button">Run audit <span aria-hidden="true">◇</span></button>
          </div>
        </div>
        <div class="audit-tabs"><select id="audit-file" class="audit-file-select" aria-label="Contract file to audit"></select><span id="audit-source-status"></span></div>
        <textarea id="audit-source" class="audit-source" spellcheck="false" aria-label="Contract source for audit"></textarea>
      </section>
      <aside class="audit-findings-pane" aria-label="Audit findings">
        <div class="pane-resize-handle vertical left" data-resize="findings-width" role="separator" aria-orientation="vertical" aria-label="Resize audit findings panel" tabindex="0" title="Drag to resize; double-click to reset"></div>
        <div class="findings-heading"><span>Findings</span><span id="finding-count" class="finding-count">0</span></div>
        <div id="audit-summary" class="audit-summary" hidden></div>
        <div class="finding-filters"><label>Severity <select id="finding-severity-filter"><option value="all">All</option><option value="critical">Critical</option><option value="high">High</option><option value="medium">Medium</option><option value="low">Low</option><option value="info">Info</option></select></label><label>Status <select id="finding-status-filter"><option value="all">All</option><option value="open">Open</option><option value="dismissed">Dismissed</option><option value="fixed">Fixed</option></select></label></div>
        <div class="audit-provider"><label for="audit-provider">AI review</label><div class="audit-provider-picker"><select id="audit-provider" aria-label="AI review provider"></select><div id="audit-empty-provider" class="audit-empty-provider" hidden><span id="audit-empty-provider-text">No AI provider key configured.</span><button id="audit-open-settings" class="text-button prompt-settings-link" type="button">Add provider key in Settings</button></div></div><div class="pane-resize-handle horizontal bottom" data-resize="provider-height" role="separator" aria-orientation="horizontal" aria-label="Resize audit provider section" tabindex="0" title="Drag to resize; double-click to reset"></div></div>
        <div id="audit-results" class="audit-results empty-state"><div class="empty-icon">◇</div><h3>No audit yet</h3><p>Run a free static + AST security check anytime, or select a configured provider above for AI deep review and ready fixes.</p></div>
      </aside>
    </div>
  `;

  const fileSelect = container.querySelector("#audit-file");
  const sourceStatus = container.querySelector("#audit-source-status");
  const auditSource = container.querySelector("#audit-source");
  if (auditableFiles.length) {
    auditableFiles.forEach((f) => fileSelect.append(new Option(f.path, f.path)));
    if (auditedFile?.path) fileSelect.value = auditedFile.path;
  } else {
    fileSelect.append(new Option("realm.gno", "realm.gno"));
    fileSelect.disabled = true;
  }
  const syncAuditSourceView = () => {
    const text = auditedFile?.content || project.source || "";
    auditSource.value = text || "// Generate or paste contract source in Create first.";
    sourceStatus.textContent = text ? "Source loaded" : "No source";
  };
  syncAuditSourceView();
  fileSelect.addEventListener("change", () => {
    auditedFile = auditableFiles.find((f) => f.path === fileSelect.value) || auditedFile;
    syncAuditSourceView();
  });

  const auditLayout = container.querySelector(".audit-layout");
  const auditFindingsPane = container.querySelector(".audit-findings-pane");
  const auditProviderPane = container.querySelector(".audit-provider");
  bindResizableHandles({
    root: auditLayout,
    storageKey: "audit.layout",
    initialState: { findingsWidth: null, providerHeight: null },
    captureSnapshot: () => ({
      layoutWidth: auditLayout.clientWidth,
      paneHeight: auditFindingsPane.clientHeight,
      findingsWidth: auditFindingsPane.getBoundingClientRect().width,
      providerHeight: auditProviderPane.getBoundingClientRect().height,
    }),
    applyState: (state) => {
      setCssPx(auditLayout, "--audit-findings-width", state.findingsWidth);
      setCssPx(auditProviderPane, "--audit-provider-height", state.providerHeight);
    },
    specs: {
      "findings-width": {
        axis: "x",
        reset: (state) => { state.findingsWidth = null; },
        update: (state, snap, dx) => {
          state.findingsWidth = clampSize(snap.findingsWidth - dx, 240, Math.max(280, snap.layoutWidth - 360));
        },
      },
      "provider-height": {
        axis: "y",
        reset: (state) => { state.providerHeight = null; },
        update: (state, snap, _dx, dy) => {
          state.providerHeight = clampSize(snap.providerHeight + dy, 72, Math.max(120, snap.paneHeight - 220));
        },
      },
    },
  });

  const runButton = container.querySelector("#run-audit");
  const exportReportButton = container.querySelector("#export-audit-report");
  const summaryBanner = container.querySelector("#audit-summary");
  const results = container.querySelector("#audit-results");
  const source = container.querySelector("#audit-source");
  const count = container.querySelector("#finding-count");
  const providerSelect = container.querySelector("#audit-provider");
  const emptyProviderBox = container.querySelector("#audit-empty-provider");
  const emptyProviderText = container.querySelector("#audit-empty-provider-text");
  const openSettingsBtn = container.querySelector("#audit-open-settings");
  const severityFilter = container.querySelector("#finding-severity-filter");
  const statusFilter = container.querySelector("#finding-status-filter");

  openSettingsBtn?.addEventListener("click", () => {
    openSettingsDrawer({ section: "providers", trigger: openSettingsBtn });
  });

  const normalizeFindingList = (rawList, defaultPath) =>
    rawList.map((finding, index) => ({
      ...finding,
      id:
        finding.id ||
        `finding-${index}-${Number(finding.line) || 0}-${String(finding.title || "").slice(0, 20)}`,
      path: finding.path || defaultPath || "",
      function: typeof finding.function === "string" ? finding.function.trim() : "",
      suggested_fix_code:
        typeof finding.suggested_fix_code === "string" ? finding.suggested_fix_code.trim() : "",
    }));

  const refreshSummaryAndExport = (findings, summaryMeta = null, modeNote = "") => {
    renderAuditSummary(summaryBanner, findings, summaryMeta, modeNote, project);
    if (exportReportButton) {
      exportReportButton.hidden = !Array.isArray(project.auditFindings);
    }
  };

  exportReportButton?.addEventListener("click", () => {
    const md = buildAuditMarkdownReport(project, project.auditFindings || [], project.auditSummary || null);
    const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${(project.name || "gooseyard-contract").replace(/[^a-z0-9-_]+/gi, "-").toLowerCase()}-audit-report.md`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    window.dispatchEvent(new CustomEvent("gooseyard:toast", { detail: "Security audit report exported." }));
  });

  source.addEventListener("click", () => clearHighlights(source));
  let auditSaveTimer = null;
  source.addEventListener("input", () => {
    // Write edits back to the audited file so other stages see them.
    if (auditedFile) {
      auditedFile.content = source.value;
      auditedFile.modified = true;
      auditedFile.updatedAt = Date.now();
    }
    project.source = source.value;
    project.updatedAt = Date.now();
    window.clearTimeout(auditSaveTimer);
    auditSaveTimer = window.setTimeout(() => {
      storage.projects.save(project).catch(() => {});
    }, 600);
    window.dispatchEvent(new CustomEvent("gooseyard:source-changed"));
  });

  let readyProviders = [];
  const syncAuditProvider = async () => {
    if (!providerSelect.isConnected) {
      window.removeEventListener("gooseyard:providers-changed", syncAuditProvider);
      return;
    }
    const status = await providers.getConfigurationStatus();
    if (!providerSelect.isConnected) return;
    readyProviders = status.readyProviders;
    const activeProvider = await providers.getActive();
    providerSelect.replaceChildren();
    if (readyProviders.length) {
      providerSelect.hidden = false;
      emptyProviderBox.hidden = true;
      readyProviders.forEach((item) => {
        const kindLabel = providers.getPreset(item.kind)?.label || providers.PROVIDER_PRESETS[item.kind]?.label || item.kind;
        const text = item.label && item.label !== kindLabel ? `${item.label} (${kindLabel})` : kindLabel;
        const opt = new Option(text, item.id);
        opt.dataset.kind = item.kind;
        providerSelect.append(opt);
      });
      if (activeProvider && readyProviders.some((p) => p.id === activeProvider.id)) {
        providerSelect.value = activeProvider.id;
      }
    } else {
      providerSelect.hidden = true;
      emptyProviderBox.hidden = false;
      if (emptyProviderText) {
        emptyProviderText.textContent = status.vaultLocked
          ? "Provider key vault is locked. Free AST checks still run."
          : status.totalSaved > 0
            ? "No saved provider has an API key set yet. Free AST checks still run."
            : "No AI provider key configured. Free AST checks still run.";
      }
    }
  };
  syncAuditProvider();
  window.addEventListener("gooseyard:providers-changed", syncAuditProvider);

  providerSelect.addEventListener("change", async () => {
    const matching = readyProviders.find((item) => item.id === providerSelect.value);
    if (matching) {
      await providers.setActive(matching.id);
    }
  });

  async function runAudit() {
    try { assertSavedCode(project, "Review"); } catch (error) { renderAuditError(results, error.message); return; }
    if (
      !source.value.trim() ||
      source.value.startsWith("// Generate or paste")
    ) {
      renderAuditError(
        results,
        "Contract source is missing. Return to Create and generate source first.",
      );
      return;
    }

    const selectedSaved = readyProviders.find((item) => item.id === providerSelect.value) || readyProviders[0] || null;
    const provider = selectedSaved?.kind || "";
    const apiKey = selectedSaved ? ((await providers.getKey(selectedSaved.id)) || selectedSaved.apiKey || "") : "";
    const canRunAI = Boolean(selectedSaved && (apiKey || providers.isKeyOptionalProvider(provider)));

    const auditStarted = performance.now();
    runButton.disabled = true;
    runButton.textContent = "Auditing… 0.0s";
    const auditTimer = window.setInterval(() => {
      if (!runButton.isConnected) { window.clearInterval(auditTimer); return; }
      runButton.textContent = `Auditing… ${((performance.now() - auditStarted) / 1000).toFixed(1)}s`;
    }, 100);
    count.textContent = "—";
    results.className = "audit-results loading-state";
    results.innerHTML =
      '<div class="test-skeleton"></div><div class="test-skeleton short"></div><p>Running static &amp; AST security checks…</p>';

    const currentPath = auditedFile?.path || "realm.gno";
    const contractFilesMap = Object.fromEntries(
      project.tree.files
        .filter((f) => /\.gno$/i.test(f.path))
        .map((f) => [f.path, f.content]),
    );
    let staticFindings = [];
    let staticSummary = null;
    let usedMCPStatic = false;
    try {
      const staticRes = await runStaticAudit({
        pkgPath: project.packagePath || "",
        path: currentPath,
        source: source.value,
        files: contractFilesMap,
      });
      if (Array.isArray(staticRes?.findings)) {
        staticFindings = staticRes.findings;
      }
      if (staticRes?.summary && typeof staticRes.summary === "object") {
        staticSummary = staticRes.summary;
      }
      usedMCPStatic = Boolean(staticRes?.used_mcp);
    } catch (_error) {}

    // Immediately show static + AST findings without waiting for an API key or LLM.
    const immediateFindings = normalizeFindingList(staticFindings, currentPath);
    if (!canRunAI) {
      try {
        project.auditFindings = immediateFindings;
        project.auditSummary = staticSummary;
        const { sourceHash } = await import("../source-state.js");
        project.auditSourceHash = sourceHash(source.value);
        project.auditRanAt = Date.now();
        await storage.projects.save(project);
        window.dispatchEvent(new CustomEvent("gooseyard:source-changed"));
      } catch (_error) {}
      refreshSummaryAndExport(
        immediateFindings,
        staticSummary,
        `Static AST${usedMCPStatic ? " + Indexer" : ""} check complete. Ready fixes can be accepted below — add a provider key in Settings for AI deep review.`,
      );
      renderFindings(results, filterFindings(immediateFindings), source, count, project, {
        auditedFile: () => auditedFile,
        onStatusChanged: () => refreshSummaryAndExport(project.auditFindings || [], project.auditSummary || staticSummary),
      });
      window.clearInterval(auditTimer);
      runButton.disabled = false;
      runButton.innerHTML = 'Run audit <span aria-hidden="true">◇</span>';
      return;
    }

    if (immediateFindings.length) {
      refreshSummaryAndExport(
        immediateFindings,
        staticSummary,
        `Static AST${usedMCPStatic ? " + Indexer" : ""} found ${immediateFindings.length} item(s); running AI deep review…`,
      );
      renderFindings(results, filterFindings(immediateFindings), source, count, project, {
        auditedFile: () => auditedFile,
      });
    }

    const staticSection = staticFindings.length
      ? `\n\nDeterministic AST + Indexer static analyzer already flagged these ${staticFindings.length} finding(s) (verify severity/lines and focus your audit on business logic, access control, accounting invariants, and edge cases):\n` +
        staticFindings.slice(0, 12).map((f) => `- [${f.severity}] line ${f.line || 0}: ${f.title} — ${f.description}`).join("\n")
      : "";

    const testContext = project.tree.files
      .filter((file) => isTestFile(file.path) && /\.gno$/i.test(file.path))
      .map((file) => `// --- ${file.path} ---\n${file.content}`)
      .join("\n\n");
    const testSection = testContext
      ? `\n\nCompanion unit tests (verify coverage and edge cases; report line numbers against Contract Source only):\n${testContext}`
      : "";
    const prompt = `Audit the following Gno smart contract source as a security reviewer.
Return ONLY valid JSON in this exact shape:
{"findings":[{"severity":"critical|high|medium|low|info","title":"short title","description":"specific explanation","line":12,"function":"FuncName","suggested_fix":"concise fix summary","suggested_fix_code":"exact replacement Go/Gno function or affected block ready to apply, or empty string if only informational"}]}
Rules:
- Use exact 1-based line numbers against Contract Source (${currentPath}).
- For every actionable finding (critical, high, medium, low), ALWAYS include "suggested_fix_code" with the complete, compilable fixed Go/Gno function (or affected import/block) so the user can accept it directly in one click.
- Do not include markdown fences or any text outside the JSON object.

Contract Source (${currentPath}):\n${source.value}${staticSection}${testSection}`;

    try {
      await providers.syncPresets();
      const model = selectedSaved?.modelId || "";
      const failover = await providers.buildFailoverPayload({
        primaryId: selectedSaved?.id,
        primaryKind: provider,
        primaryModel: model,
        primaryKey: apiKey,
      });
      const response = await chat({ provider, api_key: apiKey, model, prompt, ...failover });
      if (response.switch_notice) {
        window.dispatchEvent(new CustomEvent("gooseyard:toast", { detail: response.switch_notice }));
      }
      const raw = typeof response.message === "string" ? response.message : "";
      const aiFindings = extractFindings(raw).map((f) => ({ ...f, source: f.source || "ai_review" }));
      const staticByKey = new Map(
        staticFindings.map((sf) => [`${Number(sf.line) || 0}:${String(sf.title || "").toLowerCase()}`, sf]),
      );
      const seenKey = new Set();
      const findings = aiFindings.map((af) => {
        const key = `${Number(af.line) || 0}:${String(af.title || "").toLowerCase()}`;
        seenKey.add(key);
        const matchStatic = staticByKey.get(key);
        if (matchStatic && !String(af.suggested_fix_code || "").trim() && matchStatic.suggested_fix_code) {
          return { ...af, suggested_fix_code: matchStatic.suggested_fix_code, function: af.function || matchStatic.function };
        }
        return af;
      });
      for (const sf of staticFindings) {
        const key = `${Number(sf.line) || 0}:${String(sf.title || "").toLowerCase()}`;
        if (!seenKey.has(key)) {
          seenKey.add(key);
          findings.push(sf);
        }
      }
      const normalizedFindings = normalizeFindingList(findings, currentPath);
      project.auditFindings = normalizedFindings;
      project.auditSummary = staticSummary;
      const { sourceHash } = await import("../source-state.js");
      project.auditSourceHash = sourceHash(source.value);
      project.auditRanAt = Date.now();
      window.dispatchEvent(new CustomEvent("gooseyard:source-changed"));
      await storage.projects.save(project);
      refreshSummaryAndExport(
        normalizedFindings,
        staticSummary,
        `AST${usedMCPStatic ? " + Indexer" : ""} + AI review complete`,
      );
      renderFindings(results, filterFindings(normalizedFindings), source, count, project, {
        auditedFile: () => auditedFile,
        onStatusChanged: () => refreshSummaryAndExport(project.auditFindings || [], project.auditSummary || staticSummary),
      });
    } catch (error) {
      if (immediateFindings.length > 0) {
        project.auditFindings = immediateFindings;
        project.auditSummary = staticSummary;
        refreshSummaryAndExport(
          immediateFindings,
          staticSummary,
          `Static AST${usedMCPStatic ? " + Indexer" : ""} results shown (AI review failed: ${error.message || "unavailable"}).`,
        );
        renderFindings(results, filterFindings(immediateFindings), source, count, project, {
          auditedFile: () => auditedFile,
          onStatusChanged: () => refreshSummaryAndExport(project.auditFindings || [], project.auditSummary || staticSummary),
        });
      } else {
        if (isBackendFailure(error)) showBackendFailure(container, error);
        count.textContent = "0";
        renderAuditError(results, isBackendFailure(error)
          ? "Can't reach the backend. Please try again in a moment."
          : error.message);
      }
    } finally {
      window.clearInterval(auditTimer);
      runButton.disabled = false;
      runButton.innerHTML = 'Run audit <span aria-hidden="true">◇</span>';
    }
  }

  function filterFindings(findings) {
    const severity = severityFilter.value;
    const status = statusFilter.value;

    return findings.filter((finding) => {
      const matchesSeverity =
        severity === "all" || finding.severity === severity;
      const matchesStatus =
        status === "all" || projectFindingStatus(project, finding) === status;
      return matchesSeverity && matchesStatus;
    });
  }

  severityFilter.addEventListener("change", () => {
    const findings = project.auditFindings || [];
    const filtered = filterFindings(findings);
    renderFindings(results, filtered, source, count, project, {
      auditedFile: () => auditedFile,
      onStatusChanged: () => refreshSummaryAndExport(project.auditFindings || [], project.auditSummary || null),
    });
  });

  statusFilter.addEventListener("change", () => {
    const findings = project.auditFindings || [];
    const filtered = filterFindings(findings);
    renderFindings(results, filtered, source, count, project, {
      auditedFile: () => auditedFile,
      onStatusChanged: () => refreshSummaryAndExport(project.auditFindings || [], project.auditSummary || null),
    });
  });

  if (Array.isArray(project.auditFindings)) {
    refreshSummaryAndExport(project.auditFindings, project.auditSummary || null);
    renderFindings(results, filterFindings(project.auditFindings), source, count, project, {
      auditedFile: () => auditedFile,
      onStatusChanged: () => refreshSummaryAndExport(project.auditFindings || [], project.auditSummary || null),
    });
  }

  runButton.addEventListener("click", runAudit);
  container.querySelector(".audit-layout")?.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
      event.preventDefault();
      runAudit();
    }
  });
}

function escapeText(value) {
  const div = document.createElement("div");
  div.textContent = value;
  return div.innerHTML;
}

function extractFindings(raw) {
  let text = raw.trim();
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) text = fenced[1].trim();

  try {
    const parsed = JSON.parse(text);
    if (Array.isArray(parsed.findings)) return parsed.findings;
  } catch (_error) {
    // If the model ignores the JSON instruction, show its output safely as one info finding.
  }

  if (!text) return [];
  return [
    {
      severity: "info",
      title: "AI review summary",
      description: text,
      line: 0,
      suggested_fix: "Review the summary and verify recommendations manually.",
    },
  ];
}

function renderAuditSummary(summaryEl, findings, summaryMeta = null, modeNote = "", project = null) {
  if (!summaryEl) return;
  if (!Array.isArray(findings)) {
    summaryEl.hidden = true;
    summaryEl.replaceChildren();
    return;
  }
  const openFindings = findings.filter((f) => {
    const st = project ? projectFindingStatus(project, f) : "open";
    return st === "open";
  });
  let penalty = 0;
  for (const f of openFindings) {
    const s = String(f.severity || "info").toLowerCase();
    if (s === "critical") penalty += 25;
    else if (s === "high") penalty += 15;
    else if (s === "medium") penalty += 8;
    else if (s === "low") penalty += 3;
    else penalty += 1;
  }
  const score = Math.max(0, 100 - penalty);
  const grade = score >= 90 ? "A" : score >= 75 ? "B" : score >= 55 ? "C" : "D";

  summaryEl.hidden = false;
  summaryEl.replaceChildren();
  const topRow = document.createElement("div");
  topRow.className = "audit-summary-row";
  const badge = document.createElement("span");
  badge.className = `audit-grade grade-${grade.toLowerCase()}`;
  badge.textContent = `Grade ${grade} · ${score}/100`;
  topRow.append(badge);

  if (summaryMeta) {
    const meta = document.createElement("span");
    meta.className = "audit-summary-metrics";
    meta.textContent = `${summaryMeta.functions_analyzed || 0} funcs · ${summaryMeta.protected_entrypoints || 0}/${summaryMeta.mutating_entrypoints || 0} guarded · Tests: ${summaryMeta.has_unit_tests ? "yes" : "none"}`;
    topRow.append(meta);
  }
  summaryEl.append(topRow);
  if (modeNote) {
    const note = document.createElement("p");
    note.className = "audit-summary-note";
    note.textContent = modeNote;
    summaryEl.append(note);
  }
}

function buildAuditMarkdownReport(project, findings, summaryMeta) {
  const lines = [
    `# Gooseyard Security Audit Report`,
    ``,
    `- **Project:** ${project?.name || "Unnamed"}`,
    `- **Package Path:** ${project?.packagePath || "n/a"}`,
    `- **Generated:** ${new Date().toISOString()}`,
    `- **Findings:** ${findings.length}`,
  ];
  if (summaryMeta) {
    lines.push(`- **Static Analysis Coverage:** ${summaryMeta.functions_analyzed || 0} functions across ${summaryMeta.files_analyzed || 1} file(s), ${summaryMeta.protected_entrypoints || 0}/${summaryMeta.mutating_entrypoints || 0} mutating entrypoints guarded, Unit tests: ${summaryMeta.has_unit_tests ? "present" : "missing"}`);
  }
  lines.push(``);
  if (!findings.length) {
    lines.push(`No security findings detected.`);
    return lines.join("\n");
  }
  for (const f of findings) {
    const status = projectFindingStatus(project, f);
    lines.push(`## [${String(f.severity || "info").toUpperCase()}] ${f.title || "Finding"}`);
    lines.push(`- **File:** ${f.path || "realm.gno"}${f.line ? ` (Line ${f.line})` : ""}`);
    lines.push(`- **Status:** ${status}`);
    if (f.description) lines.push(`- **Details:** ${f.description}`);
    if (f.suggested_fix) lines.push(`- **Recommended fix:** ${f.suggested_fix}`);
    lines.push(``);
  }
  return lines.join("\n");
}

function renderFindings(container, findings, source, count, project, options = {}) {
  options.onStatusChanged?.();
  container.className = "audit-results";
  container.replaceChildren();
  count.textContent = String(findings.length);

  if (!findings.length) {
    container.className = "audit-results empty-state";
    const heading = document.createElement("h3");
    heading.textContent = "No security issues detected";
    const detail = document.createElement("p");
    detail.textContent = "All static, AST, and configured review checks passed for the current filter.";
    container.append(heading, detail);
    return;
  }

  findings
    .slice()
    .sort(
      (left, right) =>
        auditFindingSeverityRank(String(left.severity).toLowerCase()) -
        auditFindingSeverityRank(String(right.severity).toLowerCase()),
    )
    .forEach((finding, index) => {
      const severity = String(finding.severity || "info").toLowerCase();
      const allowed = ["critical", "high", "medium", "low", "info"].includes(
        severity,
      )
        ? severity
        : "info";
      const line = Number.isInteger(Number(finding.line))
        ? Number(finding.line)
        : 0;

      const card = document.createElement("article");
      card.className = "finding-card";
      card.tabIndex = 0;

      const badge = document.createElement("span");
      badge.className = `finding-severity ${allowed}`;
      badge.textContent = allowed;

      const copy = document.createElement("div");
      const titleRow = document.createElement("div");
      titleRow.className = "finding-title-row";
      const title = document.createElement("strong");
      title.textContent = finding.title || `Finding ${index + 1}`;
      titleRow.append(title);
      if (finding.source) {
        const srcTag = document.createElement("span");
        srcTag.className = "finding-source-tag";
        srcTag.textContent =
          finding.source === "ast_static" ? "AST"
          : finding.source === "indexer_static" ? "Indexer"
          : "AI";
        titleRow.append(srcTag);
      }
      const description = document.createElement("p");
      description.textContent =
        finding.description || "No description returned.";
      copy.append(titleRow, description);

      const fix = document.createElement("div");
      fix.className = "finding-fix";
      fix.textContent = `Suggested fix: ${finding.suggested_fix || "Review manually."}`;

      card.append(badge, copy);
      if (line > 0) {
        const location = document.createElement("span");
        location.className = "finding-line";
        location.textContent = `Line ${line}`;
        card.append(location);
      }
      card.append(fix);

      const status = projectFindingStatus(project, finding);
      const readyFixCode = String(finding.suggested_fix_code || "").trim();
      const targetFile =
        (finding.path && project?.tree?.files?.find((f) => f.path === finding.path)) ||
        primaryContractFile(project) ||
        project?.tree?.files?.[0] ||
        null;

      const statusLabel = document.createElement("div");
      statusLabel.className = "finding-status";
      statusLabel.textContent = `Status: ${status}`;
      card.append(statusLabel);

      if (readyFixCode && status !== "fixed") {
        const preview = document.createElement("pre");
        preview.className = "finding-code-preview";
        const codeEl = document.createElement("code");
        codeEl.textContent = readyFixCode;
        preview.append(codeEl);
        card.append(preview);
      }

      const actionsRow = document.createElement("div");
      actionsRow.className = "finding-actions-row";

      if (readyFixCode && status !== "fixed") {
        const acceptButton = document.createElement("button");
        acceptButton.type = "button";
        acceptButton.className = "button button-primary button-small finding-accept-action";
        acceptButton.textContent = "Accept fix";
        acceptButton.addEventListener("click", async (event) => {
          event.stopPropagation();
          const currentAudited = options.auditedFile?.() || null;
          const isCurrentEditorFile = Boolean(source && (!targetFile || !currentAudited || targetFile.path === currentAudited.path));
          const fullSource = isCurrentEditorFile ? source.value : (targetFile?.content ?? project?.source ?? "");
          const region = extractAffectedRegion(fullSource, {
            line: Number(finding.line) || 0,
            finding,
          });
          const nextValue = applyAffectedPatch(fullSource, region, readyFixCode);
          if (targetFile) {
            targetFile.content = nextValue;
            targetFile.modified = true;
            targetFile.updatedAt = Date.now();
          }
          syncLegacySource(project);
          project.updatedAt = Date.now();
          if (isCurrentEditorFile && source) {
            source.value = nextValue;
            source.dispatchEvent(new Event("input", { bubbles: true }));
          }
          setFindingStatus(project, finding, "fixed", "Accepted suggested audit fix");
          await storage.projects.save(project).catch(() => {});
          window.dispatchEvent(new CustomEvent("gooseyard:source-changed", { detail: { project } }));
          window.dispatchEvent(new CustomEvent("gooseyard:toast", { detail: `Fix applied to ${targetFile?.path || "contract"}.` }));
          renderFindings(container, findings, source, count, project, options);
        });
        actionsRow.append(acceptButton);
      }

      const fixButton = document.createElement("button");
      fixButton.type = "button";
      fixButton.className = "button button-secondary button-small finding-action";
      fixButton.textContent = readyFixCode ? "Review & edit" : "Generate fix";
      fixButton.addEventListener("click", (event) => {
        event.stopPropagation();
        openFixReview({
          project,
          source,
          file: targetFile,
          finding,
          onApplied: () => renderFindings(container, findings, source, count, project, options),
        });
      });
      actionsRow.append(fixButton);

      if (status === "dismissed") {
        const restore = document.createElement("button");
        restore.type = "button";
        restore.className = "text-button";
        restore.textContent = "Restore";
        restore.addEventListener("click", (event) => {
          event.stopPropagation();
          setFindingStatus(project, finding, "open");
          renderFindings(container, findings, source, count, project, options);
        });
        actionsRow.append(restore);
      } else {
        const dismiss = document.createElement("button");
        dismiss.type = "button";
        dismiss.className = "text-button";
        dismiss.textContent = "Dismiss";
        dismiss.addEventListener("click", async (event) => {
          event.stopPropagation();
          const reason = await openPromptDialog({
            title: "Dismiss finding",
            message: "Why dismiss this finding? A short reason is required.",
            label: "Reason",
            placeholder: "Explain why this finding is dismissed…",
            confirmLabel: "Dismiss",
            cancelLabel: "Cancel",
            required: true,
          });
          if (!reason?.trim()) return;
          setFindingStatus(project, finding, "dismissed", reason.trim());
          renderFindings(container, findings, source, count, project, options);
        });
        actionsRow.append(dismiss);
      }
      card.append(actionsRow);

      const jumpToLine = () => {
        if (line > 0) highlightLine(source, line);
      };
      card.addEventListener("click", jumpToLine);
      card.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          jumpToLine();
        }
      });
      container.appendChild(card);
    });
}

function renderAuditError(container, message) {
  container.className = "audit-results error-state";
  container.replaceChildren();
  const heading = document.createElement("h3");
  heading.textContent = "Audit unavailable";
  const detail = document.createElement("p");
  detail.textContent = message;
  container.append(heading, detail);
  if (/source is missing|generate source first/i.test(String(message || ""))) {
    const goCode = document.createElement("button");
    goCode.type = "button";
    goCode.className = "button button-secondary button-small";
    goCode.textContent = "Go to Code";
    goCode.addEventListener("click", () => {
      document.querySelector('.stage-tab[data-stage="create"]')?.click();
    });
    container.append(goCode);
  }
}

function highlightLine(textarea, line) {
  clearHighlights(textarea);
  const lines = textarea.value.split("\n");
  const start = lines
    .slice(0, Math.max(0, line - 1))
    .reduce((total, item) => total + item.length + 1, 0);
  const end = start + (lines[line - 1]?.length || 0);
  textarea.focus();
  textarea.setSelectionRange(start, end);
  textarea.scrollTop = Math.max(0, (line - 4) * 21);
  textarea.classList.add("highlight-target");
}

function clearHighlights(textarea) {
  textarea.classList.remove("highlight-target");
}

function projectFindingStatus(project, finding) {
  return project.findingStatuses?.[finding.id]?.status || "open";
}

function setFindingStatus(project, finding, status, reason = "") {
  project.findingStatuses = project.findingStatuses || {};
  project.findingStatuses[finding.id] = {
    status,
    reason,
    updatedAt: Date.now(),
  };
  storage.projects.save(project).catch(() => {});
}

function auditFindingSeverityRank(severity) {
  return { critical: 0, high: 1, medium: 2, low: 3, info: 4 }[severity] ?? 4;
}
