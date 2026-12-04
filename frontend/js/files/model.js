// Pure project-tree helpers. This file is deliberately independent of storage and UI.
export const PROJECT_LIMITS = Object.freeze({
  maxFiles: 100,
  maxFileBytes: 256 * 1024,
  maxProjectBytes: 2 * 1024 * 1024,
  maxDepth: 6,
  maxNameLength: 120,
});

export function validatePath(path) {
  if (typeof path !== "string") return "Path must be text.";
  if (!path || path.startsWith("/")) return "A path cannot be empty or start with /.";
  if (path.includes("\\") || path.includes("..")) return "A path cannot contain backslashes or ..";
  if ([...path].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) return "A path cannot contain control characters.";
  if (path.split("/").some((name) => !name || name.length > PROJECT_LIMITS.maxNameLength)) return "A path contains an invalid name or name over 120 characters.";
  return null;
}

export function createFile(path, content = "", origin = "user") {
  const now = Date.now();
  return { id: crypto.randomUUID?.() || `${now}-${Math.random()}`, path, content, language: languageForPath(path), createdAt: now, updatedAt: now, origin, aiNewUntilViewed: origin === "ai", modified: false, problemCount: 0, testStatus: null };
}

export function languageForPath(path) {
  if (/\.gno$/i.test(path)) return "gno";
  if (/\.json$/i.test(path)) return "json";
  if (/\.toml$/i.test(path)) return "toml";
  if (/\.md$/i.test(path)) return "markdown";
  if (/\.js$/i.test(path)) return "javascript";
  if (/\.css$/i.test(path)) return "css";
  if (/\.html$/i.test(path)) return "html";
  return "plaintext";
}

export function ensureTree(project) {
  if (!project.tree || !Array.isArray(project.tree.files)) {
    const source = typeof project.source === "string" ? project.source : "";
    project.tree = {
      files: source ? [createFile("realm.gno", source, "user")] : [],
      folders: [],
      expandedFolders: [""]
    };
  }
  project.tree.files ||= [];
  project.tree.folders ||= [];
  project.tree.expandedFolders ||= [];
  project.tree.openTabs ||= [];
  project.openTabs ||= [];
  project.history ||= [];
  return project;
}

// Open tabs live in tree.openTabs (the editor's source of truth); project.openTabs is legacy.
function mapTabs(project, mapper) {
  project.tree.openTabs = (project.tree.openTabs || []).map(mapper).filter(Boolean);
  project.openTabs = (project.openTabs || []).map(mapper).filter(Boolean);
}

function underPath(path, base) {
  return path === base || path.startsWith(`${base}/`);
}

export function folderExists(project, path) {
  ensureTree(project);
  return project.tree.folders.includes(path) || project.tree.files.some((file) => file.path.startsWith(`${path}/`));
}

// Persist an (possibly empty) folder so it survives a reload.
export function addFolder(project, path) {
  ensureTree(project);
  const lower = path.toLowerCase();
  if (project.tree.files.some((file) => file.path.toLowerCase() === lower)) throw new Error("A file with that name already exists.");
  if (project.tree.folders.some((folder) => folder.toLowerCase() === lower) || project.tree.files.some((file) => file.path.toLowerCase().startsWith(`${lower}/`))) throw new Error("A folder with that name already exists.");
  project.tree.folders.push(path);
}

export function getFile(project, path) { ensureTree(project); return project.tree.files.find((file) => file.path === path) || null; }
export function getFileCaseInsensitive(project, path) { ensureTree(project); const lower = path.toLowerCase(); return project.tree.files.find((file) => file.path.toLowerCase() === lower) || null; }

export function validateProject(project) {
  ensureTree(project);
  if (project.tree.files.length > PROJECT_LIMITS.maxFiles) return `Projects cannot contain more than ${PROJECT_LIMITS.maxFiles} files.`;
  let total = 0;
  const seen = new Set();
  for (const file of project.tree.files) {
    const pathError = validatePath(file.path);
    if (pathError) return pathError;
    if (seen.has(file.path.toLowerCase())) return `Duplicate file path: ${file.path}`;
    seen.add(file.path.toLowerCase());
    const bytes = new TextEncoder().encode(file.content || "").length;
    if (bytes > PROJECT_LIMITS.maxFileBytes) return `File exceeds 256 KB: ${file.path}`;
    total += bytes;
    const depth = file.path.split("/").length - 1;
    if (depth + 1 > PROJECT_LIMITS.maxDepth) return `Nesting exceeds 6 levels: ${file.path}`;
  }
  if (total > PROJECT_LIMITS.maxProjectBytes) return "The project exceeds 2 MB.";
  return null;
}

export function upsertFile(project, path, content, origin = "user") {
  ensureTree(project);
  const existing = getFile(project, path);
  if (existing) {
    existing.content = content;
    existing.updatedAt = Date.now();
    existing.language = languageForPath(path);
    if (origin === "ai") existing.origin = "ai";
    return existing;
  }
  const file = createFile(path, content, origin);
  project.tree.files.push(file);
  return file;
}

// Delete a file, or a folder with everything inside it, plus its tabs and folder records.
export function deletePath(project, path) {
  ensureTree(project);
  project.tree.files = project.tree.files.filter((file) => !underPath(file.path, path));
  project.tree.folders = project.tree.folders.filter((folder) => !underPath(folder, path));
  project.tree.expandedFolders = project.tree.expandedFolders.filter((folder) => !underPath(folder, path));
  mapTabs(project, (tab) => (underPath(tab.path, path) ? null : tab));
}

export function deleteFile(project, path) {
  deletePath(project, path);
}

export function renamePath(project, oldPath, newPath) {
  ensureTree(project);
  const move = (value) => (value === oldPath ? newPath : value.startsWith(`${oldPath}/`) ? `${newPath}/${value.slice(oldPath.length + 1)}` : value);
  const isFile = project.tree.files.some((file) => file.path === oldPath);
  const isFolder = project.tree.folders.includes(oldPath) || project.tree.files.some((file) => file.path.startsWith(`${oldPath}/`));
  if (!isFile && !isFolder) throw new Error(`Cannot rename ${oldPath}: it does not exist.`);
  if (newPath === oldPath) return;
  if (newPath.toLowerCase().startsWith(`${oldPath.toLowerCase()}/`)) throw new Error("A folder cannot be moved into itself.");

  const movedFiles = project.tree.files.filter((file) => underPath(file.path, oldPath));
  const others = project.tree.files.filter((file) => !underPath(file.path, oldPath));
  const otherFolders = project.tree.folders.filter((folder) => !underPath(folder, oldPath));
  for (const file of movedFiles) {
    const target = move(file.path).toLowerCase();
    for (const other of others) {
      const existing = other.path.toLowerCase();
      if (existing === target || existing.startsWith(`${target}/`) || target.startsWith(`${existing}/`)) {
        throw new Error(`Cannot rename: ${other.path} already exists.`);
      }
    }
    if (otherFolders.some((folder) => folder.toLowerCase() === target)) throw new Error(`Cannot rename: folder ${move(file.path)} already exists.`);
  }
  const newLower = newPath.toLowerCase();
  if (isFolder && !isFile && (others.some((file) => file.path.toLowerCase() === newLower) || otherFolders.some((folder) => folder.toLowerCase() === newLower))) {
    throw new Error(`Cannot rename: ${newPath} already exists.`);
  }

  for (const file of movedFiles) {
    file.path = move(file.path);
    file.language = languageForPath(file.path);
    file.updatedAt = Date.now();
  }
  project.tree.folders = project.tree.folders.map(move);
  project.tree.expandedFolders = project.tree.expandedFolders.map(move);
  mapTabs(project, (tab) => (underPath(tab.path, oldPath) ? { ...tab, path: move(tab.path) } : tab));
}

export function isTestFile(path) {
  const p = String(path || "");
  return /(^|\/)(tests|filetests)\//i.test(p) || /_(test|filetest)\.gno$/i.test(p);
}

export function primaryContractFile(project) {
  ensureTree(project);
  return (
    getFile(project, "realm.gno") ||
    project.tree.files.find((file) => /\.gno$/i.test(file.path) && !isTestFile(file.path)) ||
    project.tree.files.find((file) => !isTestFile(file.path)) ||
    project.tree.files[0] ||
    null
  );
}

export function packageDirectories(project) {
  ensureTree(project);
  const dirs = new Set();
  for (const file of project.tree.files) {
    if (isTestFile(file.path)) continue;
    if (!/\.gno$/i.test(file.path) && !/(^|\/)gnomod\.toml$/i.test(file.path) && !/(^|\/)gno\.mod$/i.test(file.path)) continue;
    const parts = file.path.split("/");
    parts.pop();
    dirs.add(parts.join("/"));
  }
  if (dirs.size === 0) {
    for (const file of project.tree.files) {
      if (!/\.gno$/i.test(file.path)) continue;
      const parts = file.path.split("/");
      parts.pop();
      dirs.add(parts.join("/"));
    }
  }
  if (dirs.size === 0 && project.tree.files.length) dirs.add("");
  return [...dirs].sort();
}

export function packageFiles(project, directory) {
  ensureTree(project);
  const prefix = directory ? `${directory}/` : "";
  return project.tree.files.filter((file) => {
    if (!file.path.startsWith(prefix)) return false;
    const relative = file.path.slice(prefix.length);
    return relative !== "" && !relative.includes("/");
  });
}

// Contract-only files for building and on-chain deployment (excludes tests/ and *_test.gno).
export function contractFiles(project, directory) {
  return packageFiles(project, directory).filter((file) => !isTestFile(file.path));
}

// Combined contract + unit test files mapped into a flat sandbox package root so
// `gno test .` compiles and executes tests stored in `tests/` against the contract.
export function testSuiteFiles(project, directory) {
  ensureTree(project);
  const baseFiles = packageFiles(project, directory);
  const out = [];
  const seen = new Set();
  const pushUnique = (name, body, path) => {
    const key = name.toLowerCase();
    if (!name || seen.has(key)) return;
    seen.add(key);
    out.push({ name, body, path });
  };
  for (const file of baseFiles) {
    if (/_filetest\.gno$/i.test(file.path)) continue;
    const rel = directory ? file.path.slice(directory.length + 1) : file.path;
    pushUnique(rel, file.content, file.path);
  }
  for (const file of project.tree.files) {
    if (!/_test\.gno$/i.test(file.path) || /_filetest\.gno$/i.test(file.path)) continue;
    const lower = file.path.toLowerCase();
    if (lower.startsWith("tests/") || (directory && lower.startsWith(`${directory.toLowerCase()}/tests/`))) {
      pushUnique(file.path.split("/").pop(), file.content, file.path);
    }
  }
  return out;
}

// Slugify a project name into a valid Gno package path component AND
// package clause. Underscores, not dashes: the package clause must be a
// valid Go-style identifier.
export function slugName(name) {
  return (
    String(name)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "") || "gooseyard_contract"
  );
}

// Rewrites unowned placeholder namespaces (`demo`, `gooseyard`) or empty paths to the
// connected wallet's address namespace (`gno.land/r/<g1address>/<realm>`) so
// on-chain /vm.m_addpkg does not fail with UnauthorizedUserError.
export function resolveDeployPackagePath(rawPath, walletAddress, projectName = "") {
  const addr = /^g1[a-z0-9]+$/.test(String(walletAddress || "").trim())
    ? String(walletAddress).trim()
    : "";
  const fallbackName = slugName(projectName);
  const trimmed = String(rawPath || "").trim();
  const match = trimmed.match(/^gno\.land\/(r|p)\/([a-z0-9][a-z0-9_-]*)\/(.+)$/);
  if (match) {
    const [, kind, ns, rest] = match;
    if (addr && (ns === "demo" || ns === "gooseyard")) {
      return `gno.land/${kind}/${addr}/${rest}`;
    }
    return trimmed;
  }
  return `gno.land/r/${addr || "demo"}/${fallbackName}`;
}

export function syncLegacySource(project) {
  ensureTree(project);
  const primary = primaryContractFile(project);
  project.source = primary?.content || "";
}

export function snapshotProject(project) {
  ensureTree(project);
  return JSON.stringify(project.tree);
}
