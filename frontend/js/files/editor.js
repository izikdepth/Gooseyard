import { icon } from "../icons.js";
import * as storage from "../storage.js";

let monacoLoadPromise = null;

export class ProjectEditor {
  constructor(container, project) {
    this.container = container;
    this.project = project;
    this.monaco = null;
    this.editor = null;
    this.diffEditor = null;
    this.activeFile = null;
    this.isPreviewing = false;
    this.loaded = false;
  }
  async mount() {
    if (!window.monaco) await loadMonaco();
    this.monaco = window.monaco;
  }
  _ensureEditor(host, value, language, readOnly) {
    if (this.editor) {
      this.editor.updateOptions({ readOnly });
      return false;
    }
    host.replaceChildren();
    this.editor = this.monaco.editor.create(host, {
      value,
      language,
      theme: "vs-dark",
      minimap: { enabled: false },
      tabSize: 4,
      insertSpaces: false,
      wordWrap: "off",
      fontSize: 12,
      readOnly,
      automaticLayout: true,
    });
    this.editor.onDidChangeModelContent(() => {
      if (this.isPreviewing || !this.activeFile) return;
      this.activeFile.content = this.editor.getValue();
      this.activeFile.modified = true;
      this.activeFile.updatedAt = Date.now();
      this.project.updatedAt = Date.now();
      window.dispatchEvent(
        new CustomEvent("gooseyard:file-edited", {
          detail: { project: this.project, file: this.activeFile },
        }),
      );
    });
    return true;
  }
  _replaceModel(value, language) {
    if (!this.editor || !this.monaco) return;
    const prevModel = this.editor.getModel();
    const model = this.monaco.editor.createModel(value, language);
    this.editor.setModel(model);
    if (prevModel && prevModel !== model) prevModel.dispose();
  }
  openFile(project, file, pinned = false, { show = true } = {}) {
    if (!file) return;
    project.tree.openTabs ||= [];
    let tab = project.tree.openTabs.find((t) => t.path === file.path);
    if (!tab) {
      tab = { path: file.path, pinned, preview: !pinned, active: false };
      project.tree.openTabs.push(tab);
    } else if (pinned) tab.pinned = true;
    this.project = project;
    if (show) {
      this.showFile(file);
    } else {
      this.renderTabs();
    }
  }
  closeFile(project, path) {
    const prevTabs = project.tree.openTabs || [];
    const closedIndex = prevTabs.findIndex((t) => t.path === path);
    const wasActive = this.activeFile?.path === path || prevTabs[closedIndex]?.active === true;
    project.tree.openTabs = prevTabs.filter((t) => t.path !== path);
    if (wasActive) {
      const nextTab =
        project.tree.openTabs[Math.min(closedIndex, project.tree.openTabs.length - 1)] ||
        project.tree.openTabs[0];
      const nextFile = nextTab && project.tree.files.find((f) => f.path === nextTab.path);
      if (nextFile) {
        this.showFile(nextFile);
        return;
      }
      this.activeFile = null;
      this.syncAfterTreeChange();
      return;
    }
    this.renderTabs();
  }
  // Re-resolve the active file after files were deleted/renamed/replaced so the
  // editor never keeps editing a stale object that is no longer in the project.
  syncAfterTreeChange() {
    const tabs = this.project.tree.openTabs || [];
    const files = this.project.tree.files;
    this.project.tree.openTabs = tabs.filter((tab) => files.some((file) => file.path === tab.path));
    const current = this.activeFile && files.find((file) => file.path === this.activeFile.path);
    if (current) {
      if (current !== this.activeFile) this.activeFile = current;
      const breadcrumb = this.container.querySelector("#breadcrumb-bar");
      if (breadcrumb) breadcrumb.textContent = current.path;
      this.renderTabs();
      return;
    }
    const nextTab = this.project.tree.openTabs.find((tab) => tab.active) || this.project.tree.openTabs[0];
    const next = nextTab && files.find((file) => file.path === nextTab.path);
    if (next) {
      this.showFile(next);
      return;
    }
    this.activeFile = null;
    this.isPreviewing = false;
    const breadcrumb = this.container.querySelector("#breadcrumb-bar");
    if (breadcrumb) {
      breadcrumb.textContent = this.project.tree.files.length
        ? "Select a file from the Explorer or press Ctrl/Cmd+P"
        : "";
    }
    if (this.editor) {
      this._replaceModel("", "plaintext");
      this.editor.updateOptions({ readOnly: true });
    }
    this.renderTabs();
  }
  renderTabs() {
    let bar = this.container.querySelector(".editor-tabs");
    if (!bar) return;
    const frag = document.createDocumentFragment();
    for (const tab of this.project.tree.openTabs || []) {
      const file = this.project.tree.files.find((f) => f.path === tab.path);
      if (!file) continue;
      const isActive = projectTreeActive(this.project, tab.path);
      const tabEl = document.createElement("div");
      tabEl.className = `editor-tab${isActive ? " active" : ""}${tab.preview ? " preview-tab" : ""}`;
      tabEl.setAttribute("role", "tab");
      tabEl.setAttribute("aria-selected", String(isActive));
      tabEl.tabIndex = 0;
      tabEl.dataset.path = tab.path;
      tabEl.title = file.path;
      const name = document.createElement("span");
      name.className = `editor-tab-label${file.modified ? " modified-name" : ""}`;
      name.textContent = file.path.split("/").pop();
      const close = document.createElement("button");
      close.type = "button";
      close.className = "editor-tab-close";
      close.setAttribute("title", "Close tab");
      close.setAttribute("data-close-icon", "true");
      close.setAttribute("aria-label", `Close ${file.path}`);
      close.append(icon("close", 14));
      close.onclick = (e) => {
        e.stopPropagation();
        this.closeFile(this.project, tab.path);
      };
      tabEl.append(name, close);
      tabEl.ondblclick = () => {
        tab.pinned = true;
        tab.preview = false;
        this.renderTabs();
      };
      tabEl.onauxclick = (e) => {
        if (e.button === 1) this.closeFile(this.project, tab.path);
      };
      tabEl.onclick = (e) => {
        if (e.target.closest(".editor-tab-close")) return;
        this.showFile(file);
      };
      tabEl.onkeydown = (e) => {
        if ((e.key === "Enter" || e.key === " ") && !e.target.closest(".editor-tab-close")) {
          e.preventDefault();
          this.showFile(file);
        }
      };
      frag.append(tabEl);
    }
    bar.replaceChildren(frag);
  }
  showFile(file) {
    if (!file) return;
    this._disposeDiffEditor();
    const alreadyShowing =
      !this.isPreviewing &&
      this.activeFile === file &&
      this.editor &&
      this.editor.getModel()?.getValue?.() === (file.content || "");
    this.isPreviewing = false;
    this.activeFile = file;
    for (const tab of this.project.tree.openTabs || [])
      tab.active = tab.path === file.path;
    const breadcrumb = this.container.querySelector("#breadcrumb-bar");
    if (breadcrumb) breadcrumb.textContent = file.path;
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("gooseyard:active-file", { detail: { path: file.path } }));
    }
    const host = this.container.querySelector(".monaco-host");
    if (!host || !this.monaco) {
      this.renderTabs();
      return;
    }
    if (!alreadyShowing) {
      const created = this._ensureEditor(host, file.content || "", file.language || languageFor(file.path), false);
      if (!created) this._replaceModel(file.content || "", languageFor(file.path));
    }
    this.renderTabs();
  }
  showPreview(path, content) {
    if (!this.monaco) return;
    const host = this.container.querySelector(".monaco-host");
    if (!host) return;
    this.isPreviewing = true;
    this.activeFile = null;
    const lang = languageFor(path);
    const created = this._ensureEditor(host, content || "", lang, true);
    if (!created) {
      const model = this.editor.getModel();
      if (!model || model.getLanguageId() !== lang) {
        this._replaceModel(content || "", lang);
      } else if (model.getValue() !== (content || "")) {
        model.setValue(content || "");
      }
    }
    const lineCount = this.editor.getModel()?.getLineCount?.() || 1;
    this.editor.revealLine(lineCount);
  }
  _disposeDiffEditor() {
    if (!this.diffEditor) return;
    const diffModel = this.diffEditor.getModel?.();
    this.diffEditor.dispose();
    diffModel?.original?.dispose?.();
    diffModel?.modified?.dispose?.();
    this.diffEditor = null;
  }
  // Shows an AI-proposed change and resolves with "accepted" or "rejected"
  // once the user decides, so callers can review multiple files in sequence.
  showDiff(original, proposed, filePath) {
    if (!this.monaco) return Promise.resolve("rejected");
    return this.mount().then(() => {
      const host = this.container.querySelector(".monaco-host");
      if (!host) return "rejected";

    // Detach the plain editor; the diff takes over the host until a decision.
    if (this.editor) {
      this.editor.getModel()?.dispose?.();
      this.editor.dispose();
      this.editor = null;
    }
    this._disposeDiffEditor();

    host.replaceChildren();
    const bar = document.createElement("div");
    bar.className = "ai-review-bar";
    const label = document.createElement("span");
    label.className = "ai-review-label";
    label.textContent = `AI review: ${filePath}`;
    const actions = document.createElement("div");
    actions.className = "ai-review-actions";
    const reject = document.createElement("button");
    reject.type = "button";
    reject.className = "button button-secondary button-small";
    reject.textContent = "Reject";
    const accept = document.createElement("button");
    accept.type = "button";
    accept.className = "button button-primary button-small";
    accept.textContent = "Accept";
    actions.append(reject, accept);
    bar.append(label, actions);
    const diffHost = document.createElement("div");
    diffHost.className = "ai-review-diff";
    host.append(bar, diffHost);

    this.diffEditor = this.monaco.editor.createDiffEditor(diffHost, {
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

    const finish = (decision) => {
      reject.disabled = true;
      accept.disabled = true;
      this._disposeDiffEditor();
      host.replaceChildren();

      const file = this.project?.tree?.files?.find(
        (item) => item.path === filePath,
      );
      if (file) {
        if (decision === "rejected") {
          // Restore the pre-change content and keep the modified marker.
          file.content = original;
          file.updatedAt = Date.now();
        } else {
          // Keep the proposed content (already applied) as the new baseline.
          file.modified = false;
          file.aiNewUntilViewed = false;
        }
        this.project.updatedAt = Date.now();
        storage.projects.save(this.project).catch(() => {});
        window.dispatchEvent(
          new CustomEvent("gooseyard:source-changed"),
        );
        this.showFile(file);
      }
      window.dispatchEvent(
        new CustomEvent("gooseyard:toast", {
          detail:
            decision === "rejected"
              ? `Reverted AI change to ${filePath}`
              : `Accepted AI change to ${filePath}`,
        }),
      );
      return decision;
    };
    return new Promise((resolve) => {
      reject.addEventListener("click", () => resolve(finish("rejected")));
      accept.addEventListener("click", () => resolve(finish("accepted")));
    });
    });
  }
  dispose() {
    this.editor?.getModel?.()?.dispose?.();
    this.editor?.dispose();
    this.editor = null;
    this._disposeDiffEditor();
    this.activeFile = null;
  }
}
export function projectTreeActive(project, path) {
  return (
    (project.tree.openTabs || []).find((t) => t.path === path)?.active === true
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
  if (window.monaco) return;
  if (monacoLoadPromise) return monacoLoadPromise;
  monacoLoadPromise = (async () => {
    if (!window.require) {
      const script = document.createElement("script");
      script.src = "https://cdn.jsdelivr.net/npm/monaco-editor@0.52.2/min/vs/loader.js";
      script.integrity = "sha384-pHG02SG8pId94Np3AbPmBEJ1yPqaH0IkJGLSNGXYmuGhkazT8Lr/57WYpbkGjJtu";
      script.crossOrigin = "anonymous";
      document.head.append(script);
      await new Promise((r) => { script.onload = r; script.onerror = r; });
    }
    if (!window.require) return;
    window.require.config({
      paths: { vs: "https://cdn.jsdelivr.net/npm/monaco-editor@0.52.2/min/vs" },
    });
    await new Promise((resolve, reject) =>
      window.require(["vs/editor/editor.main"], resolve, reject),
    );
  })().catch((err) => {
    monacoLoadPromise = null;
    throw err;
  });
  return monacoLoadPromise;
}
