import { generateContract } from "../api.js";
import * as storage from "../storage.js";
import * as providers from "../providers.js";
import { isBackendFailure, showBackendFailure } from "../backend-errors.js";

function escapeText(value) {
  const div = document.createElement("div");
  div.textContent = value;
  return div.innerHTML;
}

export async function renderCreate(container, project) {
  container.innerHTML = `
    <div class="create-layout">
      <section class="create-left">
        <div class="create-heading">
          <div><div class="eyebrow"><span></span> Create</div><h2>Describe your contract</h2></div>
          <button id="generate-contract" class="button button-primary" type="button">Generate <span aria-hidden="true">⌘↵</span></button>
        </div>

        <label class="prompt-label" for="contract-prompt">What should this contract do?</label>
        <textarea id="contract-prompt" class="contract-prompt" rows="7" placeholder="A Gno realm that lets users deposit and withdraw GNOT, while tracking each depositor’s balance."></textarea>

        <details class="model-details">
          <summary>AI provider settings</summary>
          <div class="model-grid">
            <div class="field-stack"><label for="provider">Provider</label><select id="provider"><option value="claude">Claude</option><option value="openai">ChatGPT</option><option value="quavence">Quavence</option></select></div>
            <div class="field-stack"><label for="model">Model <span>(optional)</span></label><input id="model" type="text" placeholder="Provider default" autocomplete="off" /></div>
            <div class="field-stack"><label for="api-key">API key <span>(session only)</span></label><input id="api-key" type="password" placeholder="Enter key for this request" autocomplete="off" /></div>
          </div>
          <p class="session-note">Keys are sent only to the backend for this request and are never saved in browser storage.</p>
        </details>

        <div id="generate-status" class="inline-status" aria-live="polite"></div>
      </section>

      <section class="editor-section">
        <div class="editor-tabs"><button class="editor-tab active" type="button" aria-label="realm.gno file">realm.gno</button><div class="editor-header-actions"><button id="history-button" class="button-ghost button-small" type="button">History</button><span id="editor-save-status" class="editor-save-status"><span aria-hidden="true">✓</span> <span>Saved</span></span></div></div>
        <label class="sr-only" for="contract-source">Generated Gno source</label>
        <textarea id="contract-source" class="contract-editor" spellcheck="false" aria-label="Generated Gno source">${escapeText(project.source || "// Describe a contract, then choose Generate.")}</textarea>
      </section>

      <aside class="create-results" aria-label="Generation results">
        <div class="results-heading"><span>Generation</span><span id="generation-status-pill" class="status-pill neutral">Ready</span></div>
        <div id="generation-output" class="generation-output empty-state"><div class="empty-icon">{ }</div><h3>No source yet</h3><p>Describe the contract and generate a first draft.</p></div>
      </aside>
    </div>
  `;

  const editorSection = container.querySelector(".editor-section");
  const templatePanel = document.createElement("div");
  templatePanel.className = "create-start-panel";
  templatePanel.innerHTML =
    '<h2>Start a contract</h2><p>Describe what you want to build, or pick a template</p><div class="template-grid"><button class="template-chip" type="button" data-template="Create a Gno counter realm with increment, decrement, and read methods.">Counter</button><button class="template-chip" type="button" data-template="Create a Gno token realm with balances and transfer methods.">Token</button><button class="template-chip" type="button" data-template="Create a simple DAO realm with proposals and votes.">Simple DAO</button><button class="template-chip" type="button" data-template="Create an escrow realm with deposit, release, and refund flows.">Escrow realm</button><button class="template-chip" type="button" data-template="Create a Gno faucet realm with per-address withdrawal limits.">Faucet</button><button class="template-chip" type="button" data-template="Create a Gno ticketing realm with mint and redeem methods.">Ticketing</button></div>';
  editorSection.prepend(templatePanel);
  templatePanel.querySelectorAll("[data-template]").forEach((button) =>
    button.addEventListener("click", () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "k",
          ctrlKey: true,
          bubbles: true,
        }),
      );
      window.setTimeout(() => {
        const input = document.querySelector("#ai-prompt");
        if (input) input.value = button.dataset.template;
      }, 50);
    }),
  );

  const promptInput = container.querySelector("#contract-prompt");
  const sourceInput = container.querySelector("#contract-source");
  const generateButton = container.querySelector("#generate-contract");
  const status = container.querySelector("#generate-status");
  const output = container.querySelector("#generation-output");
  const statusPill = container.querySelector("#generation-status-pill");
  const settings = {
    network: await storage.get("settings.network", "testnet"),
  };

  if (project.prompt) promptInput.value = project.prompt;

  const activeProvider = await providers.getActive();
  if (activeProvider) {
    container.querySelector("#provider").value = activeProvider.kind;
    container.querySelector("#model").value = activeProvider.modelId || "";
  }
  const activeKey = activeProvider
    ? await providers.getKey(activeProvider.id)
    : "";
  if (activeKey) container.querySelector("#api-key").value = activeKey;

  let autosaveTimer = null;
  sourceInput.addEventListener("input", () => {
    project.source = sourceInput.value;
    window.dispatchEvent(new CustomEvent("nubia:source-changed"));

    project.updatedAt = Date.now();
    container.querySelector("#editor-save-status").textContent = "Saving…";
    window.clearTimeout(autosaveTimer);
    autosaveTimer = window.setTimeout(async () => {
      const history = Array.isArray(project.history)
        ? project.history.slice()
        : [];
      history.unshift({ source: project.source, savedAt: Date.now() });
      project.history = history.slice(0, 10);
      try {
        await storage.projects.save(project);
        container.querySelector("#editor-save-status").textContent = "Saved";
      } catch (error) {
        container.querySelector("#editor-save-status").textContent =
          error.message || "Session only";
      }
    }, 500);
  });

  async function generate() {
    const prompt = promptInput.value.trim();
    const provider = container.querySelector("#provider").value;
    const model = container.querySelector("#model").value.trim();
    const apiKey = container.querySelector("#api-key").value;

    if (!prompt) {
      status.className = "inline-status error";
      status.textContent = "Describe the contract before generating.";
      promptInput.focus();
      return;
    }
    if (!apiKey) {
      status.className = "inline-status error";
      status.textContent =
        "Enter an API key in AI provider settings for this request.";
      container.querySelector(".model-details").open = true;
      container.querySelector("#api-key").focus();
      return;
    }

    project.prompt = prompt;
    await storage.projects.save(project);

    generateButton.disabled = true;
    generateButton.textContent = "Generating…";
    status.className = "inline-status running";
    status.textContent = "Generating contract source and test guidance…";
    statusPill.className = "status-pill running";
    statusPill.textContent = "Running";
    output.className = "generation-output loading-state";
    output.innerHTML =
      '<div class="skeleton-line wide"></div><div class="skeleton-line"></div><div class="skeleton-line short"></div><p>Waiting for the AI provider…</p>';

    try {
      const result = await generateContract({
        network: settings.network || "onyx",
        name:
          project.name
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-|-$/g, "") || "nubia-contract",
        package_path: `gno.land/r/nubia/${project.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
        prompt,
        provider,
        api_key: apiKey,
        model,
      });

      const source = typeof result.source === "string" ? result.source : "";
      project.source = source;
      project.updatedAt = Date.now();

      sourceInput.value = source || "// No source was returned.";
      status.className = "inline-status success";
      status.textContent = "Contract generated successfully.";
      statusPill.className = "status-pill passed";
      statusPill.textContent = "Generated";
      output.className = "generation-output";

      const message =
        typeof result.message === "string"
          ? result.message
          : "Contract source generated.";
      const testNotes =
        typeof result.tests === "string"
          ? result.tests
          : "No separate test notes were returned.";
      output.replaceChildren();

      const heading = document.createElement("h3");
      heading.textContent = "Draft ready";
      const summary = document.createElement("p");
      summary.textContent = message;
      const meta = document.createElement("div");
      meta.className = "generation-meta";
      meta.textContent = `${result.network || "onyx"} · ${result.package_path || "Package path generated"}`;
      const testHeading = document.createElement("h4");
      testHeading.textContent = "Test notes";
      const testText = document.createElement("p");
      testText.textContent = testNotes;
      output.append(heading, summary, meta, testHeading, testText);

      container.querySelector("#api-key").value = "";
    } catch (error) {
      if (isBackendFailure(error)) showBackendFailure(container, error);
      status.className = "inline-status error";
      status.textContent = isBackendFailure(error)
        ? "Can't reach the backend. Please try again in a moment."
        : error.message;
      statusPill.className = "status-pill failed";
      statusPill.textContent = "Failed";
      output.className = "generation-output error-state";

      const heading = document.createElement("h3");
      heading.textContent = "Generation failed";
      const detail = document.createElement("p");
      detail.textContent = isBackendFailure(error)
        ? "Can't reach the backend. Please try again in a moment."
        : error.message;
      output.replaceChildren(heading, detail);
    } finally {
      generateButton.disabled = false;
      generateButton.innerHTML = 'Generate <span aria-hidden="true">⌘↵</span>';
    }
  }

  container.querySelector("#provider").addEventListener("change", async () => {
    const selectedKind = container.querySelector("#provider").value;
    const items = await providers.list();
    const matching = items.find((item) => item.kind === selectedKind);
    if (!matching) return;
    await providers.setActive(matching.id);
    container.querySelector("#model").value = matching.modelId || "";
    container.querySelector("#api-key").value =
      (await providers.getKey(matching.id)) || "";
  });

  generateButton.addEventListener("click", generate);
  window.addEventListener("nubia:generate-from-prompt", (event) => {
    const options = event.detail || {};
    promptInput.value = options.prompt || promptInput.value;
    if (options.provider)
      container.querySelector("#provider").value = options.provider;
    if (options.model) container.querySelector("#model").value = options.model;
    if (options.apiKey)
      container.querySelector("#api-key").value = options.apiKey;
    generate();
  });
  promptInput.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") generate();
  });
  container.querySelector("#history-button").addEventListener("click", () => {
    const history = Array.isArray(project.history) ? project.history : [];
    if (!history.length) {
      window.dispatchEvent(
        new CustomEvent("nubia:toast", {
          detail: "No saved source versions yet",
        }),
      );
      return;
    }
    const choice = window.prompt(
      history
        .map(
          (item, index) =>
            `${index + 1}. ${new Date(item.savedAt).toLocaleString()}`,
        )
        .join("\n") + "\n\nEnter a version number to restore:",
      "1",
    );
    if (!choice) return;
    const version = history[Number(choice) - 1];
    if (!version) return;
    sourceInput.value = version.source;
    project.source = version.source;
    project.updatedAt = Date.now();
    storage.projects.save(project).catch(() => {});
  });
}
