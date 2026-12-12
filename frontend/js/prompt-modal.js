// Accessible AI prompt dialog. Provider data comes only from Settings storage.
import * as storage from "./storage.js";
import * as providers from "./providers.js?v=20261209-v41";
import { icon, shortcutLabel } from "./icons.js";
import { isGenerationActive, reconcileStaleGeneration } from "./generation-stream.js?v=20261209-v42";
import { openSettingsDrawer } from "./views/settings.js?v=20261209-v43";

export async function openPromptModal(project, onSubmit) {
  if (document.querySelector("#prompt-modal")) return;
  const opener = document.activeElement;
  const history = await storage.get("activity.promptHistory", []);
  const providerList = await providers.list();
  const activeProvider = await providers.getActive();

  const backdrop = document.createElement("dialog");
  backdrop.id = "prompt-modal";
  backdrop.className = "prompt-modal-backdrop";
  backdrop.setAttribute("aria-labelledby", "prompt-modal-title");
  backdrop.setAttribute("closedby", "any");
  backdrop.innerHTML = `<div class="prompt-modal">
    <header class="prompt-modal-heading"><h2 id="prompt-modal-title">Generate</h2><button id="close-prompt-modal" class="icon-button prompt-close" type="button" aria-label="Close Generate dialog" title="Close (Esc)"></button></header>
    <div class="prompt-modal-body">
      <label class="prompt-label" for="ai-prompt">Prompt</label>
      <textarea id="ai-prompt" class="form-control prompt-textarea" rows="4" placeholder="Describe the contract you want to build..."></textarea>
      <div id="prompt-context-chips" class="prompt-context" hidden>
        <label id="selected-code-chip" class="checkbox-chip" hidden><input id="prompt-selected-code" type="checkbox" /><span>Selected code</span></label>
        <label id="audit-chip" class="checkbox-chip" hidden><input id="prompt-audit" type="checkbox" /><span>Audit findings</span></label>
      </div>
      <div id="prompt-empty-provider" class="prompt-empty-provider" hidden><span>No AI providers saved.</span><button id="prompt-open-settings" class="text-button prompt-settings-link" type="button">Add a provider in Settings</button></div>
      <div class="prompt-options">
        <div class="field-stack"><label for="prompt-provider">Provider</label><select id="prompt-provider" class="form-control"></select></div>
        <div class="field-stack"><label for="prompt-model">Model</label><input id="prompt-model" class="form-control" type="text" list="prompt-model-options" placeholder="Provider default" /><datalist id="prompt-model-options"></datalist></div>
      </div>
      <div id="prompt-key-status" class="prompt-key-status"></div>
      <div id="prompt-api-key-wrap" class="field-stack" hidden><label for="prompt-api-key">API key <span>(session only)</span></label><input id="prompt-api-key" class="form-control" type="password" autocomplete="off" /></div>
      <div id="prompt-error" class="prompt-error" role="alert" hidden><p id="prompt-error-message"></p><button id="copy-prompt-error" class="button button-secondary button-small" type="button">Copy error details</button></div>
      <div id="recent-popover" class="recent-popover" hidden><div class="recent-heading"><strong>Recent prompts</strong><button id="clear-prompt-history" class="text-button" type="button">Clear history</button></div><div id="prompt-history" class="prompt-history-list"></div></div>
    </div>
    <footer class="prompt-modal-actions"><button id="prompt-history-button" class="button button-secondary" type="button">Recent prompts</button><div class="prompt-submit"><span class="prompt-shortcut">${shortcutLabel("Ctrl+Enter")}</span><button id="submit-ai-prompt" class="button button-primary" type="button">Generate</button></div></footer>
  </div>`;
  document.body.appendChild(backdrop);
  backdrop.querySelector("#close-prompt-modal").append(icon("close", 18));

  const prompt = backdrop.querySelector("#ai-prompt");
  const providerSelect = backdrop.querySelector("#prompt-provider");
  const modelInput = backdrop.querySelector("#prompt-model");
  const modelOptions = backdrop.querySelector("#prompt-model-options");
  const keyWrap = backdrop.querySelector("#prompt-api-key-wrap");
  const keyInput = backdrop.querySelector("#prompt-api-key");
  const keyStatus = backdrop.querySelector("#prompt-key-status");
  const submit = backdrop.querySelector("#submit-ai-prompt");
  const historyBox = backdrop.querySelector("#prompt-history");
  const recent = backdrop.querySelector("#recent-popover");
  prompt.value = project.prompt || "";

  backdrop.querySelector("#selected-code-chip").hidden =
    !project.tree?.openTabs?.length;
  backdrop.querySelector("#audit-chip").hidden = !project.auditFindings?.length;
  backdrop.querySelector("#prompt-context-chips").hidden =
    !project.tree?.openTabs?.length && !project.auditFindings?.length;

  function renderHistory() {
    historyBox.replaceChildren();
    const items = history.slice(0, 10);
    if (!items.length) {
      const p = document.createElement("p");
      p.className = "recent-empty";
      p.textContent = "No recent prompts";
      historyBox.append(p);
      return;
    }
    items.forEach((item) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "recent-prompt-item";
      b.textContent = item;
      b.addEventListener("click", () => {
        prompt.value = item;
        autoGrow();
        recent.hidden = true;
        prompt.focus();
      });
      historyBox.append(b);
    });
  }
  renderHistory();

  async function refreshProvider() {
    const selected =
      providerList.find((p) => p.id === providerSelect.value) ||
      providerList[0];
    if (!selected) {
      providerSelect.disabled = true;
      modelInput.disabled = true;
      keyWrap.hidden = true;
      keyStatus.textContent = "";
      submit.disabled = true;
      backdrop.querySelector("#prompt-empty-provider").hidden = false;
      return;
    }
    backdrop.querySelector("#prompt-empty-provider").hidden = true;
    providerSelect.disabled = false;
    modelInput.disabled = false;
    modelInput.value = selected.modelId || "";
    if (modelOptions) {
      modelOptions.replaceChildren();
      for (const candidate of providers.getRankedModels(selected.kind, selected.modelId || "", selected.fallbackModels || [])) {
        const opt = document.createElement("option");
        opt.value = candidate;
        modelOptions.append(opt);
      }
    }
    const key = await providers.getKey(selected.id);
    if (key) {
      keyWrap.hidden = true;
      keyStatus.textContent = "Key saved";
      submit.disabled = false;
    } else if (providers.isKeyOptionalProvider(selected.kind)) {
      keyWrap.hidden = true;
      keyStatus.textContent = "Local runtime (no API key needed)";
      submit.disabled = false;
    } else {
      keyWrap.hidden = false;
      keyStatus.textContent = "";
      submit.disabled = !keyInput.value.trim();
    }
  }

  providerList.forEach((item) => {
    const option = document.createElement("option");
    option.value = item.id;
    option.textContent = `${item.label || item.kind} · ${item.modelId || "Provider default"}`;
    providerSelect.append(option);
  });
  if (activeProvider) providerSelect.value = activeProvider.id;
  await refreshProvider();
  providerSelect.addEventListener("change", refreshProvider);
  keyInput.addEventListener(
    "input",
    () => (submit.disabled = !keyInput.value.trim()),
  );

  function autoGrow() {
    prompt.style.height = "auto";
    prompt.style.height = `${Math.min(Math.max(prompt.scrollHeight, 112), 240)}px`;
  }
  prompt.addEventListener("input", autoGrow);
  autoGrow();
  const oldOverflow = document.body.style.overflow;
  function onRouteChange() {
    close();
  }
  // Navigating to another route re-renders #app under this body-mounted dialog.
  window.addEventListener("hashchange", onRouteChange);
  function close() {
    if (backdrop.open) backdrop.close();
    backdrop.remove();
    window.removeEventListener("hashchange", onRouteChange);
    if (opener?.isConnected) opener.focus();
  }
  backdrop
    .querySelector("#prompt-open-settings")
    ?.addEventListener("click", () => {
      project.prompt = prompt.value;
      close();
      openSettingsDrawer({ section: "providers" });
    });
  backdrop
    .querySelector("#close-prompt-modal")
    .addEventListener("click", close);
  backdrop
    .querySelector("#prompt-history-button")
    .addEventListener("click", () => (recent.hidden = !recent.hidden));
  backdrop
    .querySelector("#clear-prompt-history")
    .addEventListener("click", async () => {
      await storage.set("activity.promptHistory", []);
      history.splice(0, history.length);
      renderHistory();
    });

  backdrop.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
      event.preventDefault();
      submit.click();
    }
  });;

  submit.addEventListener("click", async () => {
    reconcileStaleGeneration(project);
    if (isGenerationActive(project)) {
      const box = backdrop.querySelector("#prompt-error");
      box.hidden = false;
      backdrop.querySelector("#prompt-error-message").textContent = "A generation is already in progress. Cancel it before submitting a new prompt.";
      return;
    }
    const value = prompt.value.trim();
    if (!value) {
      prompt.focus();
      return;
    }
    const selected = providerList.find((p) => p.id === providerSelect.value);
    if (!selected) return;
    let apiKey = await providers.getKey(selected.id);
    if (!apiKey) apiKey = keyInput.value.trim();
    if (!apiKey && !providers.isKeyOptionalProvider(selected.kind)) {
      const box = backdrop.querySelector("#prompt-error");
      box.hidden = false;
      const msg = backdrop.querySelector("#prompt-error-message");
      msg.replaceChildren(
        document.createTextNode("No saved key for this provider. "),
      );
      const link = document.createElement("button");
      link.type = "button";
      link.className = "text-button prompt-settings-link";
      link.textContent = "Add or unlock it in Settings";
      link.addEventListener("click", () => {
        project.prompt = prompt.value;
        close();
        openSettingsDrawer({ section: "providers" });
      });
      msg.append(link);
      return;
    }
    const next = [value, ...history.filter((x) => x !== value)].slice(0, 10);
    await storage.set("activity.promptHistory", next);
    await providers.setActive(selected.id);
    submit.disabled = true;
    submit.textContent = "Generating…";
    try {
      await onSubmit({
        prompt: value,
        providerId: selected.id,
        provider: selected.kind,
        model: modelInput.value.trim(),
        apiKey,
        selectedCode: backdrop.querySelector("#prompt-selected-code").checked,
        auditFindings: backdrop.querySelector("#prompt-audit").checked,
      });
      close();
    } catch (error) {
      const box = backdrop.querySelector("#prompt-error");
      box.hidden = false;
      backdrop.querySelector("#prompt-error-message").textContent =
        error?.message || "Couldn't reach the AI provider or backend.";
      backdrop.querySelector("#copy-prompt-error").onclick = () =>
        navigator.clipboard?.writeText(
          error?.technical || error?.message || String(error),
        );
      submit.disabled = false;
      submit.textContent = "Generate";
    }
  });
  backdrop.addEventListener("close", () => {
    // Esc (native cancel/close) would otherwise leave the element in the DOM
    // and silently block reopening.
    if (backdrop.isConnected) backdrop.remove();
    window.removeEventListener("hashchange", onRouteChange);
    if (opener?.isConnected) opener.focus();
  });
  // The dialog element covers the viewport (inset: 0), so both the native
  // closedby="any" light dismiss and rect-based hit tests never see an
  // "outside" click. Clicks on the dialog element itself are overlay clicks.
  backdrop.addEventListener("pointerdown", (event) => {
    if (event.target === backdrop) close();
  });
  backdrop.showModal();
  prompt.focus();
}
