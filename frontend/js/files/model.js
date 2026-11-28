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
  project.openTabs ||= [];
  project.history ||= [];
  return project;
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

export function deleteFile(project, path) {
  ensureTree(project);
  project.tree.files = project.tree.files.filter((file) => file.path !== path);
  project.openTabs = project.openTabs.filter((tab) => tab.path !== path);
}

export function renamePath(project, oldPath, newPath) {
  ensureTree(project);
  const oldPrefix = `${oldPath}/`;
  for (const file of project.tree.files) {
    if (file.path === oldPath) file.path = newPath;
    else if (file.path.startsWith(oldPrefix)) file.path = `${newPath}/${file.path.slice(oldPrefix.length)}`;
  }
  project.openTabs = project.openTabs.map((tab) => tab.path === oldPath || tab.path.startsWith(oldPrefix)
    ? { ...tab, path: tab.path === oldPath ? newPath : `${newPath}/${tab.path.slice(oldPrefix.length)}` }
    : tab);
}

export function packageDirectories(project) {
  ensureTree(project);
  const dirs = new Set();
  for (const file of project.tree.files) {
    if (!/\.gno$/i.test(file.path) && !/^gnomod\.toml$/i.test(file.path) && !/^gno\.mod$/i.test(file.path)) continue;
    const parts = file.path.split("/");
    parts.pop();
    dirs.add(parts.join("/"));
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

// Slugify a project name into a valid Gno package path component AND
// package clause. Underscores, not dashes: the package clause must be a
// valid Go-style identifier.
export function slugName(name) {
  return (
    String(name)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "") || "nubia_contract"
  );
}

export function syncLegacySource(project) {
  ensureTree(project);
  const primary = getFile(project, "realm.gno") || project.tree.files.find((file) => /\.gno$/i.test(file.path)) || project.tree.files[0];
  project.source = primary?.content || "";
}

export function snapshotProject(project) {
  ensureTree(project);
  return JSON.stringify(project.tree);
}
