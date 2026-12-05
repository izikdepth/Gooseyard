import { languageForPath } from "./model.js?v=20261205-v12";

export function buildTree(project) {
  const folders = new Map();
  folders.set("", { name: "", path: "", folders: new Map(), files: [] });
  const ensureFolder = (folderPath) => {
    let current = "";
    let parent = folders.get("");
    for (const part of String(folderPath || "").split("/").filter(Boolean)) {
      current = current ? `${current}/${part}` : part;
      if (!folders.has(current)) {
        const created = { name: part, path: current, folders: new Map(), files: [] };
        folders.set(current, created);
        parent.folders.set(current, created);
      }
      parent = folders.get(current);
    }
    return parent;
  };
  for (const folderPath of project.tree?.folders || []) {
    if (folderPath) ensureFolder(folderPath);
  }
  for (const file of project.tree?.files || []) {
    const parts = file.path.split("/");
    const fileName = parts.pop();
    const target = parts.length ? ensureFolder(parts.join("/")) : folders.get("");
    target.files.push({ ...file, name: fileName });
  }
  return folders.get("");
}

function findFolder(folders, parts) {
  let path = "";
  let node = folders.get("");
  for (const part of parts) {
    path = path ? `${path}/${part}` : part;
    node = folders.get(path);
  }
  return node;
}

export function fileIcon(path) {
  if (path.endsWith("_filetest.gno")) return "FT";
  if (path.endsWith("_test.gno")) return "T";
  if (path.endsWith(".gno")) return "G";
  if (path.endsWith("gnomod.toml") || path.endsWith("gno.mod")) return "M";
  if (path.endsWith(".md")) return "M↓";
  return "•";
}

export function folderForPath(path) {
  const slash = path.lastIndexOf("/");
  return slash === -1 ? "" : path.slice(0, slash);
}

export function languageLabel(path) {
  return languageForPath(path);
}
