export class ProjectEditor {
  constructor(container, project) {
    this.container = container;
    this.project = project;
    this.monaco = null;
    this.editor = null;
    this.diffEditor = null;
    this.loaded = false;
  }
  async mount() {
    if (!window.monaco) await loadMonaco();
    this.monaco = window.monaco;
  }
  openFile(project, file, pinned = false) {
    if (!file) return;
    project.tree.openTabs ||= [];
    let tab = project.tree.openTabs.find((t) => t.path === file.path);
    if (!tab) {
      tab = { path: file.path, pinned, preview: !pinned };
      project.tree.openTabs.push(tab);
    } else if (pinned) tab.pinned = true;
    this.project = project;
    this.renderTabs();
  }
  closeFile(project, path) {
    project.tree.openTabs = (project.tree.openTabs || []).filter(
      (t) => t.path !== path,
    );
    this.renderTabs();
  }
  renderTabs() {
    let bar = this.container.querySelector(".editor-tabs");
    if (!bar) return;
    bar.replaceChildren();
    for (const tab of this.project.tree.openTabs || []) {
      const file = this.project.tree.files.find((f) => f.path === tab.path);
      if (!file) continue;
      const button = document.createElement("button");
      button.className = `editor-tab${projectTreeActive(this.project, tab.path) ? " active" : ""}${tab.preview ? " preview-tab" : ""}`;
      button.role = "tab";
      button.dataset.path = tab.path;
      button.innerHTML = "";
      const name = document.createElement("span");
      name.textContent = file.path.split("/").pop();
      if (file.modified) name.className = "modified-name";
      const close = document.createElement("button");
      close.className = "editor-tab-close";
      close.textContent = "×";
      close.setAttribute("aria-label", `Close ${file.path}`);
      close.onclick = (e) => {
        e.stopPropagation();
        this.closeFile(this.project, tab.path);
      };
      button.append(name, close);
      button.ondblclick = () => (tab.pinned = true);
      button.onauxclick = (e) => {
        if (e.button === 1) this.closeFile(this.project, tab.path);
      };
      button.onclick = () => this.showFile(file);
      bar.append(button);
    }
  }
  showFile(file) {
    for (const tab of this.project.tree.openTabs || [])
      tab.active = tab.path === file.path;
    const host = this.container.querySelector(".monaco-host");
    if (!host) return;
    if (!this.editor) {
      this.editor = this.monaco.editor.create(host, {
        value: file.content || "",
        language: file.language || languageFor(file.path),
        theme: "vs-dark",
        minimap: { enabled: false },
        tabSize: 4,
        insertSpaces: false,
        wordWrap: "off",
        fontSize: 12,
        automaticLayout: true,
      });
      this.editor.onDidChangeModelContent(() => {
        file.content = this.editor.getValue();
        file.modified = true;
        file.updatedAt = Date.now();
        this.project.updatedAt = Date.now();
        window.dispatchEvent(
          new CustomEvent("nubia:file-edited", {
            detail: { project: this.project, file },
          }),
        );
      });
    } else {
      const model = this.monaco.editor.createModel(
        file.content || "",
        languageFor(file.path),
      );
      this.editor.setModel(model);
    }
    this.renderTabs();
  }
  async showDiff(original, proposed, filePath) {
    if (!this.monaco) return;
    await this.mount();
    const host = this.container.querySelector(".monaco-host");
    if (!host) return;
    if (this.editor) this.editor.setModel(null);
    this.diffEditor?.dispose();
    this.diffEditor = this.monaco.editor.createDiffEditor(host, {
      theme: "vs-dark",
      renderSideBySide: true,
      readOnly: true,
      automaticLayout: true,
    });
    const originalModel = this.monaco.editor.createModel(
      original || "",
      languageFor(filePath),
    );
    const modifiedModel = this.monaco.editor.createModel(
      proposed || "",
      languageFor(filePath),
    );
    this.diffEditor.setModel({
      original: originalModel,
      modified: modifiedModel,
    });
  }
}
function projectTreeActive(project, path) {
  return (
    (project.tree.openTabs || []).find((t) => t.path === path)?.active !== false
  );
}
function languageFor(path) {
  if (/\.gno$/.test(path)) return "go";
  if (/\.json$/.test(path)) return "json";
  if (/\.toml$/.test(path)) return "toml";
  if (/\.md$/.test(path)) return "markdown";
  if (/\.js$/.test(path)) return "javascript";
  return "plaintext";
}
async function loadMonaco() {
  const script = document.createElement("script");
  script.src =
    "https://cdn.jsdelivr.net/npm/monaco-editor@0.52.2/min/vs/loader.js";
  script.integrity =
    "sha384-pHG02SG8pId94Np3AbPmBEJ1yPqaH0IkJGLSNGXYmuGhkazT8Lr/57WYpbkGjJtu";
  script.crossOrigin = "anonymous";
  document.head.append(script);
  await new Promise((r) => {
    script.onload = r;
    script.onerror = r;
  });
  if (!window.require) return;
  window.require.config({
    paths: { vs: "https://cdn.jsdelivr.net/npm/monaco-editor@0.52.2/min/vs" },
  });
  await new Promise((resolve, reject) =>
    window.require(["vs/editor/editor.main"], resolve, reject),
  );
}
