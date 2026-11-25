// Command-style AI prompt modal. It does not replace the command palette.
import * as storage from "./storage.js";
import * as providers from "./providers.js";

export async function openPromptModal(project, onSubmit) {
  if (document.querySelector("#prompt-modal")) return;
  const history = await storage.get("activity.promptHistory", []);
  const backdrop = document.createElement("div");
  backdrop.id = "prompt-modal";
  backdrop.className = "prompt-modal-backdrop";
  backdrop.innerHTML = `
    <div class="prompt-modal" role="dialog" aria-modal="true" aria-labelledby="prompt-modal-title">
      <div class="prompt-modal-heading"><h2 id="prompt-modal-title">Generate with AI</h2><button id="close-prompt-modal" class="icon-button" type="button" aria-label="Close prompt">×</button></div>
      <label for="ai-prompt">Prompt</label>
      <textarea id="ai-prompt" rows="7" placeholder="Describe the contract or paste instructions…"></textarea>
      <div class="prompt-context"><label><input id="prompt-selected-code" type="checkbox" checked /> Include selected code</label><label><input id="prompt-audit" type="checkbox" checked /> Include current audit findings</label></div>
      <div class="prompt-options"><div class="field-stack"><label for="prompt-provider">Provider</label><select id="prompt-provider"><option value="claude">Claude</option><option value="openai">ChatGPT</option><option value="quavence">Quavence</option></select></div><div class="field-stack"><label for="prompt-model">Model</label><input id="prompt-model" type="text" placeholder="Provider default" /></div><div class="field-stack"><label for="prompt-api-key">API key <span>(session only)</span></label><input id="prompt-api-key" type="password" autocomplete="off" placeholder="Enter API key" /></div></div>
      <div class="prompt-history" id="prompt-history"></div>
      <div class="prompt-modal-actions"><button id="prompt-history-button" class="button button-secondary" type="button">Last prompt</button><button id="submit-ai-prompt" class="button button-primary" type="button">Generate</button></div>
    </div>`;
  document.body.appendChild(backdrop);
  const prompt = backdrop.querySelector("#ai-prompt");
  const provider = backdrop.querySelector("#prompt-provider");
  const model = backdrop.querySelector("#prompt-model");
  const active = await providers.getActive();
  if (active) {
    provider.value = active.kind;
    model.value = active.modelId || "";
    backdrop.querySelector("#prompt-api-key").value =
      (await providers.getKey(active.id)) || "";
  }
  const historyItems = Array.isArray(history) ? history : [];
  const historyBox = backdrop.querySelector("#prompt-history");
  historyItems.slice(0, 5).forEach((item) => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = item;
    button.addEventListener("click", () => {
      prompt.value = item;
      prompt.focus();
    });
    historyBox.appendChild(button);
  });
  function close() {
    backdrop.remove();
  }
  backdrop
    .querySelector("#close-prompt-modal")
    .addEventListener("click", close);
  backdrop.addEventListener("click", (event) => {
    if (event.target === backdrop) close();
  });
  backdrop
    .querySelector("#prompt-history-button")
    .addEventListener("click", () => {
      prompt.value = historyItems[0] || project.prompt || "";
      prompt.focus();
    });
  backdrop
    .querySelector("#submit-ai-prompt")
    .addEventListener("click", async () => {
      const value = prompt.value.trim();
      if (!value) {
        prompt.focus();
        return;
      }
      const nextHistory = [
        value,
        ...historyItems.filter((item) => item !== value),
      ].slice(0, 10);
      await storage.set("activity.promptHistory", nextHistory);
      close();
      await onSubmit({
        prompt: value,
        provider: provider.value,
        model: model.value.trim(),
        apiKey: backdrop.querySelector("#prompt-api-key").value,
        selectedCode: backdrop.querySelector("#prompt-selected-code").checked,
        auditFindings: backdrop.querySelector("#prompt-audit").checked,
      });
    });
  backdrop.addEventListener("keydown", (event) => {
    if (event.key === "Escape") close();
  });
  prompt.value = project.prompt || "";
  prompt.focus();
}
