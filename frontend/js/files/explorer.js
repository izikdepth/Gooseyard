import * as storage from "../storage.js";
import {
  PROJECT_LIMITS,
  ensureTree,
  createFile,
  validatePath,
  getFileCaseInsensitive,
  deletePath,
  renamePath,
  upsertFile,
  addFolder,
  folderExists,
} from "./model.js?v=20261205-v12";
import { fileIcon, folderForPath } from "./tree.js?v=20261205-v12";
import { icon, shortcutLabel } from "../icons.js";
import { startInlineEdit } from "../ui/inline-edit.js?v=20261207-v18";
import { openConfirmDialog } from "../ui/confirm-dialog.js?v=20261209-v40";

export async function renderExplorer(container, project, editor, consolePanel) {
  ensureTree(project);
  let selectedPath = project.tree.openTabs?.[0]?.path || "";
  let selectedIsFolder = false;

  function expandWithAncestors(targetPath) {
    const set = new Set(project.tree.expandedFolders || []);
    set.add("");
    let cur = "";
    for (const part of String(targetPath || "").split("/").filter(Boolean)) {
      cur = cur ? `${cur}/${part}` : part;
      set.add(cur);
    }
    project.tree.expandedFolders = [...set];
  }
  container.innerHTML = `<div class="file-explorer-toolbar" aria-label="File explorer actions"><button data-action="new-file" aria-label="New file" title="New file"></button><button data-action="new-folder" aria-label="New folder" title="New folder"></button><button data-action="upload" aria-label="Upload files" title="Upload files"></button><button data-action="download" aria-label="Download project" title="Download project"></button><button data-action="collapse" aria-label="Collapse all folders" title="Collapse all"></button><input id="file-upload-input" type="file" multiple hidden /></div><div id="file-tree" class="file-tree" role="tree" aria-label="Project files"></div>`;
  const input = container.querySelector("#file-upload-input");
  container.querySelector('[data-action="new-file"]')?.append(icon("plus",16));
  container.querySelector('[data-action="new-folder"]')?.append(icon("folder",16));
  container.querySelector('[data-action="upload"]')?.append(icon("upload",16));
  container.querySelector('[data-action="download"]')?.append(icon("download",16));
  container.querySelector('[data-action="collapse"]')?.append(icon("collapse",16));
  const tree = container.querySelector("#file-tree");

  async function persist(message) {
    project.updatedAt = Date.now();
    await storage.projects.save(project);
    renderTree();
    if (message)
      window.dispatchEvent(new CustomEvent("gooseyard:toast", { detail: message }));
  }

  // Apply a file-tree change atomically: if validation or storage fails, restore the
  // previous tree so memory, the editor and IndexedDB never disagree.
  async function commit(message, mutate) {
    const treeSnapshot = JSON.stringify(project.tree);
    const tabsSnapshot = JSON.stringify(project.openTabs || []);
    try {
      await mutate();
      project.updatedAt = Date.now();
      await storage.projects.save(project);
    } catch (error) {
      project.tree = JSON.parse(treeSnapshot);
      project.openTabs = JSON.parse(tabsSnapshot);
      editor.syncAfterTreeChange?.();
      renderTree();
      const text = error?.message || "Could not update files.";
      consolePanel?.add("Problems", text, "error");
      window.dispatchEvent(new CustomEvent("gooseyard:toast", { detail: text }));
      return false;
    }
    editor.syncAfterTreeChange?.();
    renderTree();
    if (message)
      window.dispatchEvent(new CustomEvent("gooseyard:toast", { detail: message }));
    window.dispatchEvent(new CustomEvent("gooseyard:source-changed"));
    return true;
  }

  function makeBadge(text, title) {
    const badge = document.createElement("span");
    badge.className = "tree-badge";
    badge.textContent = text;
    badge.title = title;
    return badge;
  }

  function renderTree() {
    if (!project.tree.files.length && !project.tree.folders.length) {
      tree.innerHTML = `<div class="explorer-empty"><strong>No files yet</strong><button id="explorer-empty-new" class="button button-secondary" type="button">New file</button></div>`;
      tree.querySelector("#explorer-empty-new")?.addEventListener("click",()=>createEntry("",false));
      return;
    }
    tree.replaceChildren();
    const folders = new Map([
      ["", { path: "", name: "", files: [], children: new Map() }],
    ]);
    function folderNode(path) {
      let current = "";
      let parent = folders.get("");
      for (const part of path.split("/")) {
        current = current ? `${current}/${part}` : part;
        if (!folders.has(current)) {
          const node = { path: current, name: part, files: [], children: new Map() };
          folders.set(current, node);
          parent.children.set(current, node);
        }
        parent = folders.get(current);
      }
      return parent;
    }
    // Explicitly created (possibly empty) folders.
    for (const folderPath of project.tree.folders) {
      if (folderPath) folderNode(folderPath);
    }
    for (const file of [...project.tree.files].sort((a, b) =>
      a.path.localeCompare(b.path),
    )) {
      const parts = file.path.split("/");
      const name = parts.pop();
      const parent = parts.length ? folderNode(parts.join("/")) : folders.get("");
      parent.files.push({ ...file, name });
    }

    function appendFolder(folder, level) {
      for (const child of folder.children.values()) {
        const expanded = project.tree.expandedFolders.includes(child.path);
        const row = document.createElement("div");
        row.className = `tree-folder${selectedIsFolder && selectedPath === child.path ? " selected" : ""}`;
        row.setAttribute("role", "treeitem");
        row.setAttribute("aria-level", String(level));
        row.setAttribute("aria-expanded", String(expanded));
        row.tabIndex = selectedPath.startsWith(`${child.path}/`) ? 0 : -1;
        row.dataset.path = child.path;
        const chev = document.createElement("span");
        chev.className = "tree-chevron";
        if (expanded) chev.classList.add("expanded");
        chev.append(icon("chevron", 14));
        const glyph = document.createElement("span");
        glyph.className = "tree-folder-icon";
        glyph.textContent = "▰";
        const label = document.createElement("span");
        label.className = "tree-label";
        label.textContent = child.name;
        const menu = document.createElement("button");
        menu.className = "tree-more";
        menu.append(icon("more",16));
        menu.setAttribute("aria-label", `Actions for ${child.name}`);
        row.append(chev, glyph, label, menu);
        row.addEventListener("click", (event) => {
          if (event.target.closest(".tree-more, .inline-rename-input")) return;
          toggleFolder(child.path);
        });
        row.addEventListener("contextmenu", (event) =>
          openMenu(event, child.path, true),
        );
        row.addEventListener("keydown", (event) =>
          treeKey(event, child.path, true),
        );
        menu.addEventListener("click", (event) =>
          openMenu(event, child.path, true),
        );
        tree.append(row);
        if (expanded) {
          appendFolder(child, level + 1);
          child.files
            .sort((a, b) => a.name.localeCompare(b.name))
            .forEach((file) => appendFile(file, level + 1));
        }
      }
    }

    appendFolder(folders.get(""), 1);
    folders
      .get("")
      .files.sort((a, b) => a.name.localeCompare(b.name))
      .forEach((file) => appendFile(file, 1));

    function appendFile(file, level) {
      const row = document.createElement("div");
      row.className = `tree-file${selectedPath === file.path ? " selected" : ""}`;
      row.setAttribute("role", "treeitem");
      row.setAttribute("aria-level", String(level));
      row.setAttribute("aria-selected", String(selectedPath === file.path));
      row.tabIndex = selectedPath === file.path ? 0 : -1;
      row.dataset.path = file.path;
      const glyph = document.createElement("span");
      glyph.className = "file-type-icon";
      glyph.textContent = fileIcon(file.path);
      const label = document.createElement("span");
      label.className = "tree-label";
      label.textContent = file.name;
      const badges = document.createElement("span");
      badges.className = "tree-badges";
      if (file.modified) badges.append(makeBadge("●", "Modified"));
      if (file.aiNewUntilViewed) badges.append(makeBadge("AI", "AI-created"));
      if (file.problemCount)
        badges.append(makeBadge(String(file.problemCount), "Problems"));
      if (file.testStatus)
        badges.append(
          makeBadge(file.testStatus === "passed" ? "✓" : "!", "Test status"),
        );
      const menu = document.createElement("button");
      menu.className = "tree-more";
      menu.append(icon("more",16));
      menu.setAttribute("aria-label", `Actions for ${file.name}`);
      row.append(glyph, label, badges, menu);
      row.title = file.reason || file.path;
      row.addEventListener("click", (event) => {
        if (event.target.closest(".tree-more, .inline-rename-input")) return;
        openFile(file.path);
      });
      row.addEventListener("keydown", (event) =>
        treeKey(event, file.path, false),
      );
      row.addEventListener("contextmenu", (event) =>
        openMenu(event, file.path, false),
      );
      menu.addEventListener("click", (event) =>
        openMenu(event, file.path, false),
      );
      tree.append(row);
    }
  }

  function findTreeRow(path) {
    return [...tree.querySelectorAll("[data-path]")].find(
      (el) => el.dataset.path === path,
    );
  }

  const onActiveFile = (event) => {
    if (!tree.isConnected) {
      window.removeEventListener("gooseyard:active-file", onActiveFile);
      return;
    }
    const nextPath = event.detail?.path;
    if (!nextPath || (selectedPath === nextPath && !selectedIsFolder)) return;
    selectedPath = nextPath;
    selectedIsFolder = false;
    syncSelectionInPlace(nextPath, false);
  };
  window.addEventListener("gooseyard:active-file", onActiveFile);

  function syncSelectionInPlace(targetPath, isFolder) {
    tree.querySelectorAll("[data-path]").forEach((row) => {
      const rowIsFolder = row.classList.contains("tree-folder");
      const active = row.dataset.path === targetPath && rowIsFolder === isFolder;
      row.classList.toggle("selected", active);
      row.tabIndex = active ? 0 : -1;
      if (!rowIsFolder) row.setAttribute("aria-selected", String(active));
    });
  }

  tree.addEventListener("dblclick", (event) => {
    if (event.target.closest(".tree-more, .inline-rename-input")) return;
    const row = event.target.closest("[data-path]");
    if (!row || row.dataset.draft === "true") return;
    inlineRename(row.dataset.path, row.classList.contains("tree-folder"));
  });

  function toggleFolder(path) {
    selectedPath = path;
    selectedIsFolder = true;
    const set = new Set(project.tree.expandedFolders);
    set.has(path) ? set.delete(path) : set.add(path);
    project.tree.expandedFolders = [...set];
    persist();
  }

  async function openFile(path) {
    selectedPath = path;
    selectedIsFolder = false;
    const file = getFileCaseInsensitive(project, path);
    if (!file) {
      renderTree();
      return;
    }
    syncSelectionInPlace(file.path, false);
    if (file.aiNewUntilViewed) {
      file.aiNewUntilViewed = false;
      const row = findTreeRow(file.path);
      row?.querySelectorAll(".tree-badge").forEach((badge) => {
        if (badge.textContent === "AI") badge.remove();
      });
      project.updatedAt = Date.now();
      storage.projects.save(project).catch(() => {});
    }
    editor.openFile(project, file);
  }

  function treeKey(event, path, folder) {
    if (event.key === "Enter") folder ? toggleFolder(path) : openFile(path);
    else if (event.key === "F2") {
      event.preventDefault();
      inlineRename(path, folder);
    } else if (event.key === "Delete") {
      event.preventDefault();
      deleteTarget(path, folder);
    } else if (
      (event.key === "ArrowRight" || event.key === "ArrowLeft") &&
      folder
    ) {
      event.preventDefault();
      toggleFolder(path);
    }
  }

  let menuController = null;
  function closeContextMenu() {
    menuController?.abort();
    menuController = null;
    document.querySelector("#file-context-menu")?.remove();
  }

  function openMenu(event, path, folder) {
    event.preventDefault();
    event.stopPropagation();
    closeContextMenu();
    menuController = new AbortController();
    const menu = document.createElement("div");
    menu.id = "file-context-menu";
    menu.className = "context-menu file-context-menu";
    menu.setAttribute("role", "menu");
    const names = folder
      ? ["New file", "New folder", "Rename", "Delete", "Copy path", "Download"]
      : [
          "New file",
          "New folder",
          "Rename",
          "Duplicate",
          "Delete",
          "Copy path",
          "Download",
        ];
    names.forEach((name) => {
      const button = document.createElement("button");
      button.type = "button";
      button.setAttribute("role", "menuitem");
      button.textContent = name;
      if (name === "Delete") button.className = "danger";
      button.addEventListener("click", () => {
        closeContextMenu();
        handleMenu(name, path, folder);
      });
      menu.append(button);
    });
    document.body.append(menu);
    const rect = event.currentTarget.getBoundingClientRect();
    menu.style.left = `${Math.min(rect.right, window.innerWidth - 180)}px`;
    menu.style.top = `${Math.min(rect.bottom + 4, window.innerHeight - 300)}px`;
    window.setTimeout(() => {
      if (!menu.isConnected) return;
      document.addEventListener(
        "pointerdown",
        (pointerEvent) => {
          if (!menu.contains(pointerEvent.target)) closeContextMenu();
        },
        { signal: menuController.signal },
      );
    }, 0);
    document.addEventListener(
      "keydown",
      (keyEvent) => {
        if (keyEvent.key === "Escape") closeContextMenu();
      },
      { signal: menuController.signal },
    );
  }

  async function handleMenu(item, path, folder) {
    const parentForNew = folder ? path : folderForPath(path);
    if (item === "New file") await createEntry(parentForNew || "", false);
    if (item === "New folder") await createEntry(parentForNew || "", true);
    if (item === "Rename") await inlineRename(path, folder);
    if (item === "Delete") await deleteTarget(path, folder);
    if (item === "Duplicate") await duplicateFile(path);
    if (item === "Copy path") navigator.clipboard?.writeText(path);
    if (item === "Download") await downloadFiles(folder ? [path] : [path]);
  }

  async function createEntry(parent, folder) {
    const cleanParent = String(parent || "").replace(/^\/+|\/+$/g, "");
    if (cleanParent) {
      expandWithAncestors(cleanParent);
      renderTree();
    } else if (tree.querySelector(".explorer-empty")) {
      tree.replaceChildren();
    }

    const level = cleanParent ? cleanParent.split("/").length + 1 : 1;
    const draftRow = document.createElement("div");
    draftRow.className = folder ? "tree-folder" : "tree-file";
    draftRow.setAttribute("role", "treeitem");
    draftRow.setAttribute("aria-level", String(level));
    draftRow.dataset.draft = "true";
    if (folder) {
      const chev = document.createElement("span");
      chev.className = "tree-chevron";
      chev.append(icon("chevron", 14));
      const glyph = document.createElement("span");
      glyph.className = "tree-folder-icon";
      glyph.textContent = "▰";
      draftRow.append(chev, glyph);
    } else {
      const glyph = document.createElement("span");
      glyph.className = "file-type-icon";
      glyph.textContent = fileIcon("untitled.gno");
      draftRow.append(glyph);
    }
    const label = document.createElement("span");
    label.className = "tree-label";
    draftRow.append(label);

    const parentRow = cleanParent ? findTreeRow(cleanParent) : null;
    if (parentRow) parentRow.after(draftRow);
    else tree.prepend(draftRow);

    startInlineEdit({
      target: label,
      initialValue: folder ? "new-folder" : "untitled.gno",
      ariaLabel: folder ? "New folder name" : "New file name",
      selectStem: !folder,
      allowUnchanged: true,
      onCancel: () => renderTree(),
      onCommit: async (rawName) => {
        const name = rawName.replace(/^\/+|\/+$/g, "");
        if (!name) {
          renderTree();
          return false;
        }
        const path = cleanParent ? `${cleanParent}/${name}` : name;
        const error = validatePath(path);
        if (error) {
          consolePanel?.add("Problems", error, "error");
          window.dispatchEvent(new CustomEvent("gooseyard:toast", { detail: error }));
          renderTree();
          return false;
        }
        if (folder) {
          if (folderExists(project, path) || getFileCaseInsensitive(project, path)) {
            const dupMsg = "A file or folder with that name already exists.";
            consolePanel?.add("Problems", dupMsg, "error");
            window.dispatchEvent(new CustomEvent("gooseyard:toast", { detail: dupMsg }));
            renderTree();
            return false;
          }
          const created = await commit("Folder created", () => {
            addFolder(project, path);
            expandWithAncestors(path);
          });
          if (created) {
            selectedPath = path;
            selectedIsFolder = true;
            renderTree();
          }
          return created;
        }
        if (getFileCaseInsensitive(project, path) || folderExists(project, path)) {
          const dupMsg = "A file or folder with that name already exists.";
          consolePanel?.add("Problems", dupMsg, "error");
          window.dispatchEvent(new CustomEvent("gooseyard:toast", { detail: dupMsg }));
          renderTree();
          return false;
        }
        let file = null;
        const created = await commit("File created", () => {
          file = upsertFile(project, path, "", "user");
          if (path.includes("/")) expandWithAncestors(path.split("/").slice(0, -1).join("/"));
        });
        if (created && file) {
          selectedPath = file.path;
          selectedIsFolder = false;
          renderTree();
          editor.openFile(project, file, true);
          editor.showFile(file);
        }
        return created;
      },
    });
  }

  async function inlineRename(path, folder) {
    let row = findTreeRow(path);
    if (!row) {
      expandWithAncestors(folder ? path : folderForPath(path));
      renderTree();
      row = findTreeRow(path);
    }
    const label = row?.querySelector(".tree-label");
    if (!label) return;
    const currentName = path.split("/").pop();
    startInlineEdit({
      target: label,
      initialValue: currentName,
      ariaLabel: folder ? "Rename folder" : "Rename file",
      selectStem: !folder,
      onCommit: async (rawName) => {
        const name = rawName.replace(/^\/+|\/+$/g, "");
        if (!name || name === currentName) return false;
        const parent = folderForPath(path);
        const newPath = parent ? `${parent}/${name}` : name;
        const error = validatePath(newPath);
        if (error) {
          consolePanel?.add("Problems", error, "error");
          window.dispatchEvent(new CustomEvent("gooseyard:toast", { detail: error }));
          return false;
        }
        const ok = await commit("Renamed", () => renamePath(project, path, newPath));
        if (ok) {
          if (selectedPath && (selectedPath === path || selectedPath.startsWith(`${path}/`))) {
            selectedPath = newPath + selectedPath.slice(path.length);
          }
          renderTree();
          findTreeRow(newPath)?.focus();
        }
        return ok;
      },
    });
  }

  async function deleteTarget(path, folder) {
    const confirmed = await openConfirmDialog({
      title: folder ? "Delete folder" : "Delete file",
      message: `Delete ${path}? You can undo from the notification immediately after deleting.`,
      confirmLabel: "Delete",
      cancelLabel: "Cancel",
      tone: "danger",
    });
    if (!confirmed) return;
    const snapshot = JSON.stringify(project.tree);
    const tabsSnapshot = JSON.stringify(project.openTabs || []);
    const ok = await commit("Deleted", () => deletePath(project, path));
    if (!ok) return;
    if (selectedPath === path || selectedPath.startsWith(`${path}/`)) selectedPath = "";
    const toast = document.createElement("div");
    toast.className = "toast project-delete-toast";
    toast.append(document.createTextNode(`${path} deleted`));
    const undo = document.createElement("button");
    undo.textContent = "Undo";
    undo.addEventListener("click", () => {
      toast.remove();
      commit("Delete undone", () => {
        project.tree = JSON.parse(snapshot);
        project.openTabs = JSON.parse(tabsSnapshot);
      });
    });
    toast.append(undo);
    document.querySelector("#toast-region")?.append(toast);
    window.setTimeout(() => toast.remove(), 10000);
  }

  async function duplicateFile(path) {
    const file = getFileCaseInsensitive(project, path);
    if (!file) return;
    const dot = file.path.lastIndexOf(".");
    const slash = file.path.lastIndexOf("/");
    const candidate =
      dot > slash
        ? `${file.path.slice(0, dot)}-copy${file.path.slice(dot)}`
        : `${file.path}-copy`;
    if (getFileCaseInsensitive(project, candidate)) {
      consolePanel?.add(
        "Problems",
        "A duplicate file already exists.",
        "error",
      );
      return;
    }
    await commit("File duplicated", () => upsertFile(project, candidate, file.content, "user"));
  }

  async function downloadFiles(paths) {
    const JSZip = await loadZip();
    if (!JSZip) {
      consolePanel?.add("Problems", "ZIP download is unavailable.", "error");
      return;
    }
    const zip = new JSZip();
    for (const file of project.tree.files) {
      if (
        !paths.length ||
        paths.some(
          (path) => file.path === path || file.path.startsWith(`${path}/`),
        )
      )
        zip.file(file.path, file.content);
    }
    const blob = await zip.generateAsync({ type: "blob" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${project.name || "project"}.zip`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function loadZip() {
    if (window.JSZip) return window.JSZip;
    const script = document.createElement("script");
    script.src = "https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js";
    script.integrity = "sha384-+mbV2IY1Zk/X1p/nWllGySJSUN8uMs+gUAN10Or95UBH0fpj6GfKgPmgC5EXieXG";
    script.crossOrigin = "anonymous";
    document.head.append(script);
    await new Promise((resolve) => {
      script.onload = resolve;
      script.onerror = resolve;
    });
    return window.JSZip || null;
  }

  container
    .querySelector('[data-action="new-file"]')
    .addEventListener("click", () => createEntry(selectedIsFolder ? selectedPath : "", false));
  container
    .querySelector('[data-action="new-folder"]')
    .addEventListener("click", () => createEntry(selectedIsFolder ? selectedPath : "", true));
  container
    .querySelector('[data-action="upload"]')
    .addEventListener("click", () => input.click());
  container
    .querySelector('[data-action="download"]')
    .addEventListener("click", () => downloadFiles([]));
  container
    .querySelector('[data-action="collapse"]')
    .addEventListener("click", () => {
      project.tree.expandedFolders = [];
      persist("Folders collapsed");
    });
  async function importFiles(fileList, useRelativePath, message) {
    const items = [];
    for (const file of fileList) {
      if (file.size > PROJECT_LIMITS.maxFileBytes) {
        consolePanel?.add("Problems", `${file.name} exceeds 256 KB`, "error");
        continue;
      }
      const path = (useRelativePath && file.webkitRelativePath) || file.name;
      const error = validatePath(path);
      if (error) {
        consolePanel?.add("Problems", `${file.name}: ${error}`, "error");
        continue;
      }
      items.push({ path, content: new TextDecoder().decode(await file.arrayBuffer()) });
    }
    if (!items.length) return;
    await commit(message, () => {
      for (const item of items) {
        const existing = getFileCaseInsensitive(project, item.path);
        upsertFile(project, existing ? existing.path : item.path, item.content, "user");
      }
    });
  }
  input.addEventListener("change", async () => {
    await importFiles([...input.files], true, "Upload complete");
    input.value = "";
  });
  container.addEventListener("dragover", (event) => {
    event.preventDefault();
    container.classList.add("drop-active");
  });
  container.addEventListener("dragleave", () =>
    container.classList.remove("drop-active"),
  );
  container.addEventListener("drop", async (event) => {
    event.preventDefault();
    container.classList.remove("drop-active");
    await importFiles([...event.dataTransfer.files], false, "Files uploaded");
  });

  renderTree();
  return {
    render: renderTree,
    openFile,
    selectPath: (path) => {
      selectedPath = path;
      renderTree();
    },
  };
}
