import { testContract, buildContract } from "../api.js?v=20261209-v41";
import { assertSavedCode } from "../generation-stream.js?v=20261209-v42";
import { isBackendFailure, showBackendFailure } from "../backend-errors.js";
import * as storage from "../storage.js";
import { openFixReview } from "../fix-review.js?v=20261209-v43";
import { ensureTree, packageDirectories, contractFiles, testSuiteFiles, primaryContractFile, syncLegacySource } from "../files/model.js?v=20261205-v12";
import { bindResizableHandles, clampSize, setCssPx } from "../ui/resizable.js?v=20261207-v26";

function appendTextWithFileLinks(targetEl, text, project, directory) {
  const raw = String(text || "");
  const pattern = /([A-Za-z0-9_./-]+\.gno):(\d+)/g;
  let last = 0;
  let match;
  while ((match = pattern.exec(raw)) !== null) {
    if (match.index > last) {
      targetEl.append(document.createTextNode(raw.slice(last, match.index)));
    }
    const resolved = resolveFailingFile(project, `${match[1]}:${match[2]}`, directory);
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "test-detail-link";
    btn.textContent = match[0];
    btn.title = "Open in Code editor";
    btn.addEventListener("click", () => {
      window.dispatchEvent(new CustomEvent("gooseyard:open-stage-location", {
        detail: { path: resolved?.path || match[1], line: Number(match[2]) || 1 },
      }));
    });
    targetEl.append(btn);
    last = pattern.lastIndex;
  }
  if (last < raw.length) targetEl.append(document.createTextNode(raw.slice(last)));
}

function resolveFailingFile(project, text, directory) {
  const files = project?.tree?.files || [];
  if (!files.length) return null;
  const raw = String(text || "");
  const matches = [...raw.matchAll(/(?:^|[\s(:])([A-Za-z0-9_./-]+\.gno):(\d+)/gm)];
  for (const match of matches) {
    const ref = match[1].replace(/^\.\//, "");
    const direct = directory ? `${directory}/${ref}` : ref;
    const found =
      files.find((f) => f.path === ref || f.path === direct) ||
      files.find((f) => f.path.endsWith(`/${ref}`) || f.path.split("/").pop() === ref.split("/").pop());
    if (found) return found;
  }
  return contractFiles(project, directory)[0] || primaryContractFile(project) || files[0];
}

function makeTextElement(tag, className, text) {
  const element = document.createElement(tag);
  element.className = className;
  element.textContent = text;
  return element;
}

const DEFAULT_TEST_LAYOUT = Object.freeze({
  logWidth: null,
  summaryWidth: null,
  summaryHeight: null,
  summaryCols: null,
  resultsTop: null,
  resultsHeight: null,
  resultsLeft: null,
  resultsWidth: null,
});

function bindResizableTestPanes(container) {
  const layoutEl = container.querySelector(".test-layout");
  const mainEl = container.querySelector(".test-main");
  const summaryWrap = container.querySelector(".test-summary-wrap");
  const summaryEl = container.querySelector(".test-summary");
  const resultsWrap = container.querySelector(".test-results-wrap");
  const resultsEl = container.querySelector("#test-results");
  if (!layoutEl || !mainEl || !summaryWrap || !summaryEl || !resultsWrap || !resultsEl) {
    return;
  }

  const innerMainWidth = () => {
    const styles = window.getComputedStyle(mainEl);
    const padX = (parseFloat(styles.paddingLeft) || 0) + (parseFloat(styles.paddingRight) || 0);
    return Math.max(260, mainEl.clientWidth - padX);
  };

  bindResizableHandles({
    root: container,
    storageKey: "test.layout",
    initialState: DEFAULT_TEST_LAYOUT,
    captureSnapshot: () => ({
      layoutWidth: layoutEl.clientWidth,
      mainWidth: innerMainWidth(),
      logWidth: container.querySelector(".test-log-panel")?.getBoundingClientRect().width || 320,
      summaryWidth: summaryWrap.getBoundingClientRect().width,
      summaryHeight: summaryEl.getBoundingClientRect().height,
      summaryColWidths: [...summaryEl.querySelectorAll(".test-summary-item")].map((item) => item.getBoundingClientRect().width),
      resultsTop: parseFloat(window.getComputedStyle(resultsWrap).marginTop) || 12,
      resultsHeight: resultsEl.getBoundingClientRect().height,
      resultsLeft: parseFloat(window.getComputedStyle(resultsWrap).marginLeft) || 0,
      resultsWidth: resultsWrap.getBoundingClientRect().width,
    }),
    applyState: (state) => {
      setCssPx(layoutEl, "--test-log-width", state.logWidth);
      setCssPx(summaryWrap, "--test-summary-width", state.summaryWidth);
      setCssPx(summaryEl, "--test-summary-height", state.summaryHeight);
      if (Array.isArray(state.summaryCols) && state.summaryCols.length === 3) {
        state.summaryCols.forEach((weight, idx) => {
          summaryEl.style.setProperty(`--test-summary-c${idx + 1}`, `${weight.toFixed(3)}fr`);
        });
      } else {
        ["--test-summary-c1", "--test-summary-c2", "--test-summary-c3"].forEach((prop) => {
          summaryEl.style.removeProperty(prop);
        });
      }
      setCssPx(resultsWrap, "--test-results-gap", state.resultsTop);
      setCssPx(resultsEl, "--test-results-height", state.resultsHeight);
      setCssPx(resultsWrap, "--test-results-left", state.resultsLeft);
      setCssPx(resultsWrap, "--test-results-width", state.resultsWidth);
    },
    specs: {
      "log-width": {
        axis: "x",
        reset: (state) => { state.logWidth = null; },
        update: (state, snap, dx) => {
          state.logWidth = clampSize(snap.logWidth - dx, 200, Math.max(240, snap.layoutWidth - 360));
        },
      },
      "summary-col-1": {
        axis: "x",
        reset: (state) => { state.summaryCols = null; },
        update: (state, snap, dx) => {
          const [w1, w2, w3] = snap.summaryColWidths;
          const pair = w1 + w2;
          if (pair < 140) return;
          const next1 = clampSize(w1 + dx, 68, pair - 68);
          state.summaryCols = [next1, pair - next1, w3];
        },
      },
      "summary-col-2": {
        axis: "x",
        reset: (state) => { state.summaryCols = null; },
        update: (state, snap, dx) => {
          const [w1, w2, w3] = snap.summaryColWidths;
          const pair = w2 + w3;
          if (pair < 140) return;
          const next2 = clampSize(w2 + dx, 68, pair - 68);
          state.summaryCols = [w1, next2, pair - next2];
        },
      },
      "summary-width": {
        axis: "x",
        reset: (state) => { state.summaryWidth = null; },
        update: (state, snap, dx) => {
          state.summaryWidth = clampSize(snap.summaryWidth + dx, 240, snap.mainWidth);
        },
      },
      "summary-height": {
        axis: "y",
        reset: (state) => { state.summaryHeight = null; },
        update: (state, snap, _dx, dy) => {
          state.summaryHeight = clampSize(snap.summaryHeight + dy, 46, 200);
        },
      },
      "results-top": {
        axis: "y",
        reset: (state) => { state.resultsTop = null; state.resultsHeight = null; },
        update: (state, snap, _dx, dy) => {
          const minHeight = 120;
          const maxGap = Math.min(180, snap.resultsTop + snap.resultsHeight - minHeight);
          const nextTop = clampSize(snap.resultsTop + dy, 4, Math.max(4, maxGap));
          state.resultsTop = nextTop;
          state.resultsHeight = clampSize(snap.resultsHeight - (nextTop - snap.resultsTop), minHeight, 900);
        },
      },
      "results-height": {
        axis: "y",
        reset: (state) => { state.resultsHeight = null; },
        update: (state, snap, _dx, dy) => {
          state.resultsHeight = clampSize(snap.resultsHeight + dy, 120, 900);
        },
      },
      "results-left": {
        axis: "x",
        reset: (state) => { state.resultsLeft = null; state.resultsWidth = null; },
        update: (state, snap, dx) => {
          const rightEdge = snap.resultsLeft + snap.resultsWidth;
          const nextLeft = clampSize(snap.resultsLeft + dx, 0, Math.max(0, rightEdge - 240));
          state.resultsLeft = nextLeft;
          state.resultsWidth = rightEdge - nextLeft;
        },
      },
      "results-width": {
        axis: "x",
        reset: (state) => { state.resultsWidth = null; },
        update: (state, snap, dx) => {
          state.resultsWidth = clampSize(snap.resultsWidth + dx, 240, Math.max(240, snap.mainWidth - snap.resultsLeft));
        },
      },
    },
  });
}

export function renderTest(container, project) {
  ensureTree(project);
  syncLegacySource(project);

  container.innerHTML = `
    <div class="test-layout">
      <section class="test-main">
        <div class="test-heading"><div><div class="eyebrow"><span></span> Test</div><h2>Run contract tests</h2></div><div class="test-heading-actions"><button id="build-only" class="button button-secondary" type="button">Build only</button><button id="run-tests" class="button button-primary" type="button">Run tests <span aria-hidden="true">▶</span></button></div></div>
        <div class="test-summary-wrap">
          <div class="test-summary">
            <div class="test-summary-item"><span>Package</span><strong id="test-package"></strong><div class="pane-resize-handle vertical right" data-resize="summary-col-1" role="separator" aria-orientation="vertical" aria-label="Resize Package and Status columns" tabindex="0" title="Drag to resize; double-click to reset"></div></div>
            <div class="test-summary-item"><span>Status</span><strong id="test-status" class="status-text neutral">Ready</strong><div class="pane-resize-handle vertical right" data-resize="summary-col-2" role="separator" aria-orientation="vertical" aria-label="Resize Status and Duration columns" tabindex="0" title="Drag to resize; double-click to reset"></div></div>
            <div class="test-summary-item"><span>Duration</span><strong id="test-duration">—</strong></div>
          </div>
          <div class="pane-resize-handle vertical right" data-resize="summary-width" role="separator" aria-orientation="vertical" aria-label="Resize summary box width" tabindex="0" title="Drag to resize; double-click to reset"></div>
          <div class="pane-resize-handle horizontal bottom" data-resize="summary-height" role="separator" aria-orientation="horizontal" aria-label="Resize summary box height" tabindex="0" title="Drag to resize; double-click to reset"></div>
        </div>
        <div class="test-results-wrap">
          <div id="test-results" class="test-results empty-state"><div class="empty-icon">✓</div><h3>No test run yet</h3><p>Run the contract to see pass/fail status and logs.</p></div>
          <div class="pane-resize-handle horizontal top" data-resize="results-top" role="separator" aria-orientation="horizontal" aria-label="Adjust space above test results" tabindex="0" title="Drag to adjust spacing; double-click to reset"></div>
          <div class="pane-resize-handle horizontal bottom" data-resize="results-height" role="separator" aria-orientation="horizontal" aria-label="Resize test results height" tabindex="0" title="Drag to resize; double-click to reset"></div>
          <div class="pane-resize-handle vertical left" data-resize="results-left" role="separator" aria-orientation="vertical" aria-label="Adjust left edge of test results" tabindex="0" title="Drag to resize; double-click to reset"></div>
          <div class="pane-resize-handle vertical right" data-resize="results-width" role="separator" aria-orientation="vertical" aria-label="Adjust right edge of test results" tabindex="0" title="Drag to resize; double-click to reset"></div>
        </div>
      </section>
      <aside class="test-log-panel" aria-label="Test output"><div class="pane-resize-handle vertical left" data-resize="log-width" role="separator" aria-orientation="vertical" aria-label="Resize log output panel" tabindex="0" title="Drag to resize; double-click to reset"></div><div class="log-heading"><span>Log output</span><button id="copy-test-log" class="icon-button" type="button" aria-label="Copy test log" title="Copy log">⧉</button></div><pre id="test-log"><code>No output.</code></pre></aside>
    </div>
  `;
  bindResizableTestPanes(container);

  const runButton = container.querySelector("#run-tests");
  const buildButton = container.querySelector("#build-only");
  const statusText = container.querySelector("#test-status");
  const durationText = container.querySelector("#test-duration");
  const results = container.querySelector("#test-results");
  const log = container.querySelector("#test-log code");
  const packageName = container.querySelector("#test-package");
  const copyButton = container.querySelector("#copy-test-log");

  const selectedPackageDir = () => {
    const dirs = packageDirectories(project);
    return project.selectedPackage && dirs.includes(project.selectedPackage)
      ? project.selectedPackage
      : dirs[0] || "";
  };

  function renderResultPanel(result, { mode = "test" } = {}) {
    const passed = result.status === "passed";
    const isBuild = mode === "build";
    const label = isBuild
      ? passed ? "Build passed" : "Build failed"
      : passed ? "Passed" : result.status || "Failed";
    statusText.textContent = label;
    statusText.className = `status-text ${passed ? "passed" : "failed"}`;

    const outputParts = [
      result.command ? `$ ${result.command}` : "",
      result.output || "",
      result.error || "",
    ].filter(Boolean);
    log.textContent = outputParts.join("\n\n") || "No output was returned.";

    results.className = `test-results ${passed ? "passed-state" : "failed-state"}`;
    results.replaceChildren();

    const resultRow = document.createElement("div");
    resultRow.className = "test-result-row";
    const icon = document.createElement("span");
    icon.className = `test-result-icon ${passed ? "passed" : "failed"}`;
    icon.textContent = passed ? "✓" : "!";
    const headline = isBuild
      ? passed ? "Gno build passed" : "Gno build failed"
      : passed ? "Gno test suite passed" : "Gno test suite failed";
    const summaryText = passed
      ? isBuild
        ? "The contract compiled without build errors."
        : "The test command completed without a reported failure."
      : result.output || result.error || "The backend reported an unsuccessful run.";
    const copy = document.createElement("div");
    copy.append(
      makeTextElement("strong", "", headline),
      makeTextElement("p", "", summaryText),
    );
    resultRow.append(icon, copy);
    if (!passed) {
      const fixButton = document.createElement("button");
      fixButton.type = "button";
      fixButton.className = "button button-secondary button-small test-fix-action";
      fixButton.textContent = "Fix with AI";
      fixButton.addEventListener("click", () => {
        const failureSummary = [
          isBuild ? "Gno build failure" : "Gno test failure",
          result.command ? `Command: ${result.command}` : "",
          result.output || "",
          result.error || "",
        ]
          .filter(Boolean)
          .join("\n\n");
        const targetFile = resolveFailingFile(
          project,
          `${result.output || ""}\n${result.error || ""}`,
          selectedPackageDir(),
        );
        openFixReview({
          project,
          file: targetFile,
          testFailure: failureSummary,
          onApplied: () => {
            statusText.textContent = "Fix applied — re-run";
            statusText.className = "status-text neutral";
          },
        });
      });
      resultRow.append(fixButton);
    }
    results.appendChild(resultRow);

    const details = document.createElement("dl");
    details.className = "test-details";
    const directory = selectedPackageDir();
    for (const [key, value] of [
      ["Status", result.status || "unknown"],
      ["Command", result.command || "Not returned"],
      ["Output", result.output || "None"],
      ["Errors", result.error || "None"],
    ]) {
      const wrapper = document.createElement("div");
      const dd = document.createElement("dd");
      if (!passed && (key === "Output" || key === "Errors") && value && value !== "None") {
        appendTextWithFileLinks(dd, value, project, directory);
      } else {
        dd.textContent = value;
      }
      wrapper.append(makeTextElement("dt", "", key), dd);
      details.appendChild(wrapper);
    }
    results.appendChild(details);
  }

  packageName.textContent = project.name || "Untitled contract";
  if (project.testResults) {
    renderResultPanel(project.testResults, { mode: "test" });
  }

  async function runTests() {
    try { assertSavedCode(project, "Testing"); } catch (error) { statusText.textContent = error.message; statusText.className = "status-text failed"; return; }
    const directory = selectedPackageDir();
    const suiteFiles = testSuiteFiles(project, directory);
    if (!suiteFiles.length) {
      statusText.textContent = "No source";
      statusText.className = "status-text failed";
      results.className = "test-results error-state";
      results.replaceChildren(
        makeTextElement("h3", "", "Source is missing"),
        makeTextElement(
          "p",
          "",
          "Generate or paste contract source in the Create stage first.",
        ),
      );
      log.textContent = "Source is missing.";
      return;
    }

    const started = performance.now();
    runButton.disabled = true;
    runButton.textContent = "Running… 0.0s";
    const runTimer = window.setInterval(() => {
      if (!runButton.isConnected) { window.clearInterval(runTimer); return; }
      runButton.textContent = `Running… ${((performance.now() - started) / 1000).toFixed(1)}s`;
    }, 100);
    statusText.textContent = "Running";
    statusText.className = "status-text running";
    durationText.textContent = "…";
    results.className = "test-results loading-state";
    results.innerHTML =
      '<div class="test-skeleton"></div><div class="test-skeleton short"></div><p>Starting Gno test command…</p>';
    log.textContent = "Waiting for backend output…";

    const persistTestResult = async (res) => {
      project.testResults = {
        status: res.status || "failed",
        command: res.command || "",
        output: res.output || "",
        error: res.error || "",
        ranAt: Date.now(),
      };
      const { sourceHash } = await import("../source-state.js");
      project.testSourceHash = sourceHash(project.source);
      project.testRanAt = Date.now();
      window.dispatchEvent(new CustomEvent("gooseyard:source-changed"));
      project.updatedAt = Date.now();
      await storage.projects.save(project);
    };

    try {
      const result = await testContract({
        name:
          project.name
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-|-$/g, "") || "gooseyard-contract",
        files: suiteFiles.map(({ name, body }) => ({ name, body })),
      });

      durationText.textContent = ((performance.now() - started) / 1000).toFixed(1) + "s";
      renderResultPanel(result, { mode: "test" });
      await persistTestResult(result);
    } catch (error) {
      durationText.textContent =
        ((performance.now() - started) / 1000).toFixed(1) + "s";
      if (!isBackendFailure(error) && error?.data && typeof error.data === "object" && error.data.status) {
        renderResultPanel(error.data, { mode: "test" });
        await persistTestResult(error.data);
      } else {
        if (isBackendFailure(error)) showBackendFailure(container, error);
        statusText.textContent = "Failed";
        statusText.className = "status-text failed";
        log.textContent = isBackendFailure(error)
          ? "Can't reach the backend. Please try again in a moment."
          : error.message;
        results.className = "test-results error-state";
        results.replaceChildren(
          makeTextElement("h3", "", "Unable to run tests"),
          makeTextElement("p", "", isBackendFailure(error)
            ? "Can't reach the backend. Please try again in a moment."
            : error.message),
        );
      }
    } finally {
      window.clearInterval(runTimer);
      runButton.disabled = false;
      runButton.innerHTML = 'Run tests <span aria-hidden="true">▶</span>';
    }
  }

  runButton.addEventListener("click", runTests);

  buildButton.addEventListener("click", async () => {
    const directory = selectedPackageDir();
    const contractFileSet = contractFiles(project, directory);
    if (!contractFileSet.length) {
      statusText.textContent = "No source";
      statusText.className = "status-text failed";
      log.textContent = "Source is missing.";
      return;
    }
    const started = performance.now();
    buildButton.disabled = true;
    buildButton.textContent = "Building…";
    statusText.textContent = "Building";
    statusText.className = "status-text running";
    durationText.textContent = "…";
    results.className = "test-results loading-state";
    results.innerHTML =
      '<div class="test-skeleton"></div><div class="test-skeleton short"></div><p>Building contract package…</p>';
    log.textContent = "Waiting for backend build output…";
    try {
      const result = await buildContract({
        name:
          project.name
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-|-$/g, "") || "gooseyard-contract",
        files: contractFileSet.map((file) => ({
          name: directory ? file.path.slice(directory.length + 1) : file.path,
          body: file.content,
        })),
      });
      durationText.textContent = ((performance.now() - started) / 1000).toFixed(1) + "s";
      renderResultPanel(result, { mode: "build" });
    } catch (error) {
      durationText.textContent = ((performance.now() - started) / 1000).toFixed(1) + "s";
      if (!isBackendFailure(error) && error?.data && typeof error.data === "object" && error.data.status) {
        renderResultPanel(error.data, { mode: "build" });
      } else {
        if (isBackendFailure(error)) showBackendFailure(container, error);
        const unavailable = error.status === 503;
        statusText.textContent = unavailable ? "Build unavailable" : "Build failed";
        statusText.className = `status-text ${unavailable ? "neutral" : "failed"}`;
        log.textContent = isBackendFailure(error)
          ? "Can't reach the backend. Please try again in a moment."
          : error.message;
        results.className = "test-results error-state";
        results.replaceChildren(
          makeTextElement("h3", "", unavailable ? "Build unavailable" : "Build failed"),
          makeTextElement("p", "", isBackendFailure(error)
            ? "Can't reach the backend. Please try again in a moment."
            : error.message),
        );
      }
    } finally {
      buildButton.disabled = false;
      buildButton.textContent = "Build only";
    }
  });

  copyButton.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(log.textContent);
      copyButton.textContent = "✓";
      window.setTimeout(() => {
        copyButton.textContent = "⧉";
      }, 1600);
    } catch (_error) {
      copyButton.textContent = "!";
    }
  });
}
