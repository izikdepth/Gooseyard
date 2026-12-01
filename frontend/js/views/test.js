import { testContract, buildContract } from "../api.js";
import { assertSavedCode } from "../generation-stream.js";
import { isBackendFailure, showBackendFailure } from "../backend-errors.js";
import * as storage from "../storage.js";
import { ensureTree, packageDirectories, packageFiles, syncLegacySource } from "../files/model.js";

function makeTextElement(tag, className, text) {
  const element = document.createElement(tag);
  element.className = className;
  element.textContent = text;
  return element;
}

export function renderTest(container, project) {
  ensureTree(project);
  syncLegacySource(project);

  container.innerHTML = `
    <div class="test-layout">
      <section class="test-main">
        <div class="test-heading"><div><div class="eyebrow"><span></span> Test</div><h2>Run contract tests</h2></div><div class="test-heading-actions"><button id="build-only" class="button button-secondary" type="button">Build only</button><button id="run-tests" class="button button-primary" type="button">Run tests <span aria-hidden="true">▶</span></button></div></div>
        <div class="test-summary"><div class="test-summary-item"><span>Package</span><strong id="test-package"></strong></div><div class="test-summary-item"><span>Status</span><strong id="test-status" class="status-text neutral">Ready</strong></div><div class="test-summary-item"><span>Duration</span><strong id="test-duration">—</strong></div></div>
        <div id="test-results" class="test-results empty-state"><div class="empty-icon">✓</div><h3>No test run yet</h3><p>Run the contract to see pass/fail status and logs.</p></div>
      </section>
      <aside class="test-log-panel" aria-label="Test output"><div class="log-heading"><span>Log output</span><button id="copy-test-log" class="icon-button" type="button" aria-label="Copy test log" title="Copy log">⧉</button></div><pre id="test-log"><code>No output.</code></pre></aside>
    </div>
  `;

  const runButton = container.querySelector("#run-tests");
  const statusText = container.querySelector("#test-status");
  const durationText = container.querySelector("#test-duration");
  const results = container.querySelector("#test-results");
  const log = container.querySelector("#test-log code");
  const packageName = container.querySelector("#test-package");
  const copyButton = container.querySelector("#copy-test-log");

  packageName.textContent = project.name || "Untitled contract";
  if (project.testResults) {
    statusText.textContent =
      project.testResults.status === "passed" ? "Passed" : "Failed";
    statusText.className = `status-text ${project.testResults.status === "passed" ? "passed" : "failed"}`;
    log.textContent =
      [
        project.testResults.command ? `$ ${project.testResults.command}` : "",
        project.testResults.output || "",
        project.testResults.error || "",
      ]
        .filter(Boolean)
        .join("\n\n") || "No output.";
  }

  async function runTests() {
    try { assertSavedCode(project, "Testing"); } catch (error) { statusText.textContent = error.message; statusText.className = "status-text failed"; return; }
    const directories = packageDirectories(project);
    const directory = directories[0] || "";
    const packageFileSet = packageFiles(project, directory);
    if (!packageFileSet.length) {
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
    runButton.textContent = "Running…";
    statusText.textContent = "Running";
    statusText.className = "status-text running";
    durationText.textContent = "…";
    results.className = "test-results loading-state";
    results.innerHTML =
      '<div class="test-skeleton"></div><div class="test-skeleton short"></div><p>Starting Gno test command…</p>';
    log.textContent = "Waiting for backend output…";

    try {
      const result = await testContract({
        name:
          project.name
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-|-$/g, "") || "nubia-contract",
        files: packageFileSet.map((file) => ({
          name: directory ? file.path.slice(directory.length + 1) : file.path,
          body: file.content,
        })),
      });

      const elapsed = ((performance.now() - started) / 1000).toFixed(1) + "s";
      durationText.textContent = elapsed;

      const passed = result.status === "passed";
      statusText.textContent = passed ? "Passed" : result.status || "Failed";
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
      const copy = document.createElement("div");
      copy.append(
        makeTextElement(
          "strong",
          "",
          passed ? "Gno test suite passed" : "Gno test suite failed",
        ),
        makeTextElement(
          "p",
          "",
          passed
            ? "The test command completed without a reported failure."
            : result.error || "The backend reported an unsuccessful test run.",
        ),
      );
      resultRow.append(icon, copy);
      results.appendChild(resultRow);

      const details = document.createElement("dl");
      details.className = "test-details";
      for (const [label, value] of [
        ["Status", result.status || "unknown"],
        ["Command", result.command || "Not returned"],
        ["Gas", "Not returned by this backend"],
        ["Errors", result.error || "None"],
      ]) {
        const wrapper = document.createElement("div");
        wrapper.append(
          makeTextElement("dt", "", label),
          makeTextElement("dd", "", value),
        );
        details.appendChild(wrapper);
      }
      results.appendChild(details);

      project.testResults = {
        status: result.status || (passed ? "passed" : "failed"),
        command: result.command || "",
        output: result.output || "",
        error: result.error || "",
        ranAt: Date.now(),
      };
      const { sourceHash } = await import("../source-state.js");
      project.testSourceHash = sourceHash(project.source);
      project.testRanAt = Date.now();
      window.dispatchEvent(new CustomEvent("nubia:source-changed"));
      project.updatedAt = Date.now();
      await storage.projects.save(project);
    } catch (error) {
      if (isBackendFailure(error)) showBackendFailure(container, error);
      durationText.textContent =
        ((performance.now() - started) / 1000).toFixed(1) + "s";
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
    } finally {
      runButton.disabled = false;
      runButton.innerHTML = 'Run tests <span aria-hidden="true">▶</span>';
    }
  }

  runButton.addEventListener("click", runTests);

  const buildButton = container.querySelector("#build-only");
  buildButton.addEventListener("click", async () => {
    const directories = packageDirectories(project);
    const directory = directories[0] || "";
    const packageFileSet = packageFiles(project, directory);
    if (!packageFileSet.length) {
      statusText.textContent = "No source";
      statusText.className = "status-text failed";
      log.textContent = "Source is missing.";
      return;
    }
    buildButton.disabled = true;
    buildButton.textContent = "Building…";
    statusText.textContent = "Building";
    statusText.className = "status-text running";
    log.textContent = "Waiting for backend build output…";
    try {
      const result = await buildContract({
        name:
          project.name
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-|-$/g, "") || "nubia-contract",
        files: packageFileSet.map((file) => ({
          name: directory ? file.path.slice(directory.length + 1) : file.path,
          body: file.content,
        })),
      });
      const passed = result.status === "passed";
      statusText.textContent = passed ? "Build passed" : `Build ${result.status || "failed"}`;
      statusText.className = `status-text ${passed ? "passed" : "failed"}`;
      log.textContent =
        [
          result.command ? `$ ${result.command}` : "",
          result.output || "",
          result.error || "",
        ]
          .filter(Boolean)
          .join("\n\n") || "No output was returned.";
    } catch (error) {
      if (isBackendFailure(error)) showBackendFailure(container, error);
      const unavailable = error.status === 503;
      statusText.textContent = unavailable ? "Build unavailable" : "Build failed";
      statusText.className = `status-text ${unavailable ? "neutral" : "failed"}`;
      log.textContent = isBackendFailure(error)
        ? "Can't reach the backend. Please try again in a moment."
        : error.message;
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
