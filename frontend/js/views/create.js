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
    <div class="code-workspace" id="code-workspace">
      <aside class="view-rail" aria-label="Workspace views">
        <button data-view="files" class="view-rail-button active" title="Files" aria-label="Files">▱</button>
        <button data-view="search" class="view-rail-button" title="Search" aria-label="Search">⌕</button>
        <button data-view="test" class="view-rail-button" title="Tests" aria-label="Tests">✓</button>
        <button data-view="audit" class="view-rail-button" title="Audit" aria-label="Audit">◇</button>
        <button data-view="deploy" class="view-rail-button" title="Deploy" aria-label="Deploy">↗</button>
        <button data-view="settings" class="view-rail-button view-rail-bottom" title="Settings" aria-label="Settings">⚙</button>
      </aside>
      <aside id="explorer-panel" class="explorer-panel" aria-label="File explorer">
        <div class="panel-heading"><strong>Explorer</strong><button id="explorer-collapse" class="icon-button" aria-label="Collapse explorer">‹</button></div>
        <div id="explorer-host"></div>
      </aside>
      <main class="code-center">
        <div class="breadcrumb-bar" id="breadcrumb-bar">No file open</div>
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
    import("../files/model.js"),
    import("../files/explorer.js"),
    import("../files/editor.js"),
    import("../files/console.js"),
    import("../files/tabs.js"),
    import("../files/ai-ops.js"),
    import("../storage.js"),
  ]);
  modelModule.ensureTree(project);
  const consolePanel = new consoleModule.WorkspaceConsole(
    container.querySelector("#workspace-console"),
  );
  consolePanel.mount();
  const editor = new editorModule.ProjectEditor(
    container.querySelector(".code-center"),
    project,
  );
  await editor.mount();
  const explorer = await explorerModule.renderExplorer(
    container.querySelector("#explorer-host"),
    project,
    editor,
    consolePanel,
  );
  tabsModule.bindEditorKeys(project, editor);

  const openTab = project.tree.openTabs?.[0]?.path;
  const firstFile = openTab
    ? project.tree.files.find((file) => file.path === openTab)
    : project.tree.files[0];
  if (firstFile) {
    editor.openFile(project, firstFile, true);
    editor.showFile(firstFile);
  }

  container.querySelectorAll("[data-view]").forEach((button) =>
    button.addEventListener("click", () => {
      container
        .querySelectorAll("[data-view]")
        .forEach((item) => item.classList.toggle("active", item === button));
      const view = button.dataset.view;
      if (view === "test")
        document.querySelector('.stage-tab[data-stage="test"]')?.click();
      else if (view === "audit")
        document.querySelector('.stage-tab[data-stage="audit"]')?.click();
      else if (view === "deploy")
        document.querySelector('.stage-tab[data-stage="deploy"]')?.click();
      else if (view === "settings") location.hash = "#/settings";
    }),
  );
  container
    .querySelector("#explorer-collapse")
    ?.addEventListener("click", () =>
      container
        .querySelector("#code-workspace")
        .classList.toggle("explorer-collapsed"),
    );

  window.addEventListener("nubia:generate-from-prompt", async (event) => {
    try {
      const [{ generateContract }, providers] = await Promise.all([
        import("../api.js"),
        import("../providers.js"),
      ]);
      const active = await providers.getActive();
      const apiKey =
        event.detail?.apiKey ||
        (active ? await providers.getKey(active.id) : "");
      if (!apiKey)
        throw new Error(
          "Enter an API key in AI provider settings for this request.",
        );
      consolePanel.add("AI", "Waiting for the AI provider…", "running");
      const network = await storageModule.get("settings.network", "testnet");
      const result = await generateContract({
        network,
        name: project.name,
        prompt: event.detail?.prompt || project.prompt,
        provider: event.detail?.provider || active?.kind || "claude",
        api_key: apiKey,
        model: event.detail?.model || active?.modelId || "",
      });
      const operations = Array.isArray(result.operations)
        ? result.operations
        : aiModule.adaptLegacyGeneration(result);
      await aiModule.applyOperations(project, operations, async (queue) => {
        for (const item of queue) {
          await editor.showDiff(item.original, item.proposed, item.op.path);
          consolePanel.add(
            "Console",
            `Review required: ${item.op.path}`,
            "warning",
            `${item.op.path}:1`,
          );
        }
      });
      for (const op of operations) {
        consolePanel.add(
          "AI",
          `${op.action === "delete" ? "Deleted" : op.action === "rename" ? "Renamed" : "Created"} ${op.path}`,
          "success",
        );
        if (op.action === "create" || op.action === "update") {
          const file = project.tree.files.find(
            (entry) => entry.path === op.path,
          );
          if (file) {
            editor.openFile(project, file, true);
            editor.showFile(file);
          }
        }
      }
      explorer.render();
      window.dispatchEvent(
        new CustomEvent("nubia:toast", {
          detail: "AI file operations applied; modified files require review.",
        }),
      );
    } catch (error) {
      consolePanel.add("AI", error.message, "error");
    }
  });

  window.addEventListener("nubia:open-location", (event) => {
    const file = project.tree.files.find(
      (item) => item.path === event.detail.path,
    );
    if (file) {
      editor.openFile(project, file, true);
      editor.showFile(file);
    }
  });
  window.dispatchEvent(
    new CustomEvent("nubia:toast", {
      detail: project.tree.files.length
        ? "Project workspace ready"
        : "No files yet — use the AI prompt or create a file",
    }),
  );
  return;
}
