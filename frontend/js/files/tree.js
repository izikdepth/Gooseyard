import { languageForPath } from "./model.js";

export function buildTree(project) {
  const folders = new Map();
  folders.set("", { name: "", path: "", folders: new Map(), files: [] });
  for (const file of project.tree?.files || []) {
    const parts = file.path.split("/");
    const fileName = parts.pop();
    let parent = "";
    let node = folders.get("");
    for (const part of parts) {
      parent = parent ? `${parent}/${part}` : part;
      if (!folders.has(parent))
        folders.set(parent, {
          name: part,
          path: parent,
          folders: new Map(),
          files: [],
        });
      node = folders.get(parent);
    }
    const root = findFolder(folders, parts);
    root.files.push({ ...file, name: fileName });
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
