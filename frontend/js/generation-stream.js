import * as storage from "./storage.js";
import { ensureTree, validatePath, validateProject, upsertFile, deletePath, renamePath, getFile } from "./files/model.js?v=20261205-v12";

// Tracks only genuinely in-flight AI generation requests in this browser tab.
// Persisted or orphaned `status === "generating"` drafts without an active entry
// mean no AI call is actually running (e.g. backend disconnect or page reload).
const activeGenerations = new Map();

function projectKey(project) {
  return project?.id || "__default__";
}

function hasPartialOutput(draft) {
  if (!draft) return false;
  return Object.keys(draft.files || {}).length > 0 || String(draft.raw || "").trim().length > 0;
}

export function registerActiveGeneration(project, requestId, controller = null) {
  if (!requestId) return;
  activeGenerations.set(projectKey(project), { requestId, controller, startedAt: Date.now() });
}

export function updateActiveGenerationController(project, requestId, controller) {
  const entry = activeGenerations.get(projectKey(project));
  if (entry && entry.requestId === requestId) {
    entry.controller = controller;
  }
}

export function clearActiveGeneration(project, requestId = null) {
  const key = projectKey(project);
  const entry = activeGenerations.get(key);
  if (!entry) return;
  if (!requestId || entry.requestId === requestId) {
    activeGenerations.delete(key);
  }
}

export function isGenerationActive(project) {
  if (!project || project.generationDraft?.status !== "generating") return false;
  const entry = activeGenerations.get(projectKey(project));
  return Boolean(entry && entry.requestId === project.generationDraft.requestId);
}

export function reconcileStaleGeneration(project) {
  const draft = project?.generationDraft;
  if (!draft || draft.status !== "generating") return false;
  if (isGenerationActive(project)) return false;

  if (hasPartialOutput(draft)) {
    draft.status = "failed";
    draft.error = {
      code: "disconnected",
      message: "The previous generation was interrupted before completing.",
    };
  } else {
    project.generationDraft = null;
  }
  project.updatedAt = Date.now();
  globalThis.window?.dispatchEvent?.(
    new CustomEvent("gooseyard:draft-changed", { detail: { project, draft: project.generationDraft } }),
  );
  return true;
}

export function beginGeneration(project, requestId, meta = {}) {
  ensureTree(project);
  registerActiveGeneration(project, requestId);
  project.generationDraft = {
    requestId,
    status: "generating",
    raw: "",
    files: {},
    activeFile: "",
    baselineTree: JSON.stringify(project.tree),
    prompt: typeof meta.prompt === "string" ? meta.prompt : (project.prompt || ""),
    providerId: meta.providerId || "",
    provider: meta.provider || "",
    model: meta.model || "",
    error: null,
  };
  project.updatedAt = Date.now();
  return project.generationDraft;
}

export function appendDraft(project, chunk) {
  const draft = project.generationDraft;
  if (!draft || draft.status !== "generating") return null;
  if (chunk?.requestId && chunk.requestId !== draft.requestId) return null;
  const delta = typeof chunk?.text === "string" ? chunk.text : "";
  if (delta) {
    draft.raw += delta;
    const parsed = parseDraftFiles(draft.raw);
    const paths = Object.keys(parsed);
    for (const [path, content] of Object.entries(parsed)) {
      if (!validatePath(path)) draft.files[path] = content;
    }
    const hinted = typeof chunk?.file === "string" && !validatePath(chunk.file) ? chunk.file : "";
    if (hinted && draft.files[hinted] !== undefined) {
      draft.activeFile = hinted;
    } else if (paths.length > 0) {
      draft.activeFile = paths[paths.length - 1];
    } else if (hinted) {
      draft.activeFile = hinted;
    }
  } else if (typeof chunk?.file === "string" && !validatePath(chunk.file)) {
    draft.activeFile = chunk.file;
  }
  return draft;
}

export function setGenerationState(project, status, error = null, requestId = null) {
  if (!project.generationDraft) return;
  if (requestId && project.generationDraft.requestId !== requestId) return;
  if (status !== "generating") {
    clearActiveGeneration(project, requestId || project.generationDraft.requestId);
  }
  project.generationDraft.status = status;
  project.generationDraft.error = error ? { code: error.code || "provider_error", message: error.message || String(error) } : null;
  project.updatedAt = Date.now();
}

export function cancelGeneration(project, requestId = null) {
  const entry = activeGenerations.get(projectKey(project));
  if (entry && (!requestId || entry.requestId === requestId)) {
    try { entry.controller?.abort(); } catch {}
    activeGenerations.delete(projectKey(project));
  }
  setGenerationState(project, "cancelled", null, requestId);
}

export function discardDraft(project) {
  clearActiveGeneration(project);
  project.generationDraft = null;
  project.updatedAt = Date.now();
}

export function hasDraft(project) {
  reconcileStaleGeneration(project);
  const draft = project?.generationDraft;
  const status = draft?.status;
  if (!status || status === "saved") return false;
  if ((status === "failed" || status === "cancelled") && Object.keys(draft.files || {}).length === 0) {
    return false;
  }
  return true;
}

export function getContinuationPayload(project) {
  const draft = project?.generationDraft;
  if (!draft || !["failed", "cancelled"].includes(draft.status)) return null;
  const partialFiles = draft.files && typeof draft.files === "object" ? { ...draft.files } : {};
  const raw = typeof draft.raw === "string" ? draft.raw : "";
  const prompt = String(draft.prompt || project?.prompt || "").trim();
  if (!Object.keys(partialFiles).length && !raw.trim() && !prompt) return null;
  return {
    requestId: draft.requestId || "",
    status: draft.status,
    prompt,
    providerId: draft.providerId || "",
    provider: draft.provider || "",
    model: draft.model || "",
    activeFile: draft.activeFile || "",
    partialFiles,
    rawTail: raw.length > 2400 ? raw.slice(-2400) : raw,
  };
}

export function buildContinuationPrompt({ prompt = "", partialFiles = {}, activeFile = "", rawTail = "" } = {}) {
  const entries = Object.entries(partialFiles || {}).filter(
    ([path, content]) => path && typeof content === "string" && content.trim().length > 0,
  );
  const parts = [
    "Continue and complete the previous interrupted Gno contract generation from where the prior provider stopped.",
  ];
  if (String(prompt || "").trim()) {
    parts.push(`Original goal:\n${String(prompt).trim()}`);
  }
  if (entries.length) {
    parts.push(
      `Partially generated files are supplied in the edit context (${entries.map(([path]) => path).join(", ")}). Keep any complete sections intact, finish incomplete logic or files${activeFile ? ` (especially ${activeFile})` : ""}, add any missing tests or gnomod.toml, and return complete valid file contents via JSON operations.`,
    );
  }
  if (String(rawTail || "").trim()) {
    parts.push(`Previous stream stopped near:\n${String(rawTail).trim().slice(-1200)}`);
  }
  return parts.join("\n\n");
}

export function assertSavedCode(project, action = "Test, review, or deploy") {
  if (hasDraft(project)) {
    const status = project.generationDraft.status;
    throw new Error(`${action} is unavailable while a generation draft exists (${status}). Discard or save the draft first.`);
  }
}

export function parseDraftFiles(raw) {
  const files = {};
  if (typeof raw !== "string") return files;

  // Completed and in-progress delimited blocks: === FILE: path | reason: ... === ...
  const delimitedHeader = /=== FILE:\s*([^\n|]+?)(?:\s*\|\s*reason:[^\n]*)?\s*===/gi;
  const headers = [...raw.matchAll(delimitedHeader)];
  for (let i = 0; i < headers.length; i++) {
    const path = headers[i][1].trim();
    const start = headers[i].index + headers[i][0].length;
    const nextStart = i + 1 < headers.length ? headers[i + 1].index : raw.length;
    const body = raw.slice(start, nextStart);
    const endIdx = body.search(/===\s*END FILE\s*===/i);
    const slice = endIdx >= 0 ? body.slice(0, endIdx) : body;
    if (!validatePath(path)) {
      files[path] = stripFence(slice);
    }
  }

  // Incremental JSON object operation extraction: pair each "content" string
  // (complete or actively streaming) with the latest "path" inside the current
  // operations entry so live streaming updates as characters arrive.
  const pathPattern = /"path"\s*:\s*"((?:\\.|[^"\\])*)"/g;
  const contentStartPattern = /"content"\s*:\s*"/g;
  const pathHits = [...raw.matchAll(pathPattern)]
    .map((m) => ({ index: m.index, path: decodeJsonString(m[1]) }))
    .filter((hit) => hit.path && !validatePath(hit.path));
  const contentHits = [...raw.matchAll(contentStartPattern)];

  let pathCursor = 0;
  for (const hit of contentHits) {
    const contentOffset = hit.index + hit[0].length;
    while (pathCursor + 1 < pathHits.length && pathHits[pathCursor + 1].index < hit.index) {
      pathCursor++;
    }
    const owner = pathHits[pathCursor];
    if (!owner || owner.index > hit.index) continue;
    // Skip if another complete/partial operation started after this "path".
    const { value } = decodePartialJsonString(raw, contentOffset);
    files[owner.path] = value;
  }

  return files;
}

function decodeJsonString(value) {
  try { return JSON.parse(`"${value}"`); } catch { return null; }
}

function decodePartialJsonString(raw, startIndex) {
  let out = "";
  for (let i = startIndex; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '"') {
      return { value: out, closed: true };
    }
    if (ch !== "\\") {
      out += ch;
      continue;
    }
    if (i + 1 >= raw.length) {
      return { value: out, closed: false };
    }
    const next = raw[++i];
    if (next === "n") out += "\n";
    else if (next === "r") out += "\r";
    else if (next === "t") out += "\t";
    else if (next === "b") out += "\b";
    else if (next === "f") out += "\f";
    else if (next === '"' || next === "\\" || next === "/") out += next;
    else if (next === "u") {
      const hex = raw.slice(i + 1, i + 5);
      if (/^[0-9a-fA-F]{4}$/.test(hex)) {
        out += String.fromCharCode(parseInt(hex, 16));
        i += 4;
      } else {
        return { value: out, closed: false };
      }
    } else {
      out += next;
    }
  }
  return { value: out, closed: false };
}

function stripFence(text) {
  return text.trim().replace(/^```(?:gno|json|text)?\s*/i, "").replace(/```\s*$/i, "").trim();
}

export async function saveDraftAtomically(project, operations, requestId = null, options = {}) {
  ensureTree(project);
  const draft = project.generationDraft;
  if (draft && requestId && draft.requestId && draft.requestId !== requestId) {
    throw new Error("Ignored stale generation result because a newer request is active.");
  }
  if (!options?.allowPartial && draft?.status === "cancelled") {
    throw new Error("Generation was cancelled and will not overwrite saved files.");
  }
  if (!Array.isArray(operations) || operations.length === 0) {
    throw new Error("No file operations were returned to save.");
  }

  const baselineTree = draft?.baselineTree ? JSON.parse(draft.baselineTree) : null;
  // Start from the CURRENT tree so files/folders the user created or edited while
  // the AI was streaming are kept; only paths the AI touches are conflict-checked.
  const candidate = JSON.parse(JSON.stringify({ ...project, generationDraft: undefined }));
  ensureTree(candidate);

  for (const op of operations) {
    const action = op.op || op.action;
    const pathError = validatePath(op.path);
    if (pathError) throw new Error(pathError);
    const baselineFile = baselineTree ? getFile({ tree: baselineTree }, op.path) : null;
    const currentFile = getFile(project, op.path);
    if (baselineFile && currentFile && baselineFile.content !== currentFile.content) {
      throw new Error(`A user edit changed ${op.path} while generation was running. Discard the draft or retry.`);
    }
    if (action === "create" || action === "update") {
      if (typeof op.content !== "string") throw new Error(`AI operation ${op.path} needs text content.`);
      const file = upsertFile(candidate, op.path, op.content, "ai");
      file.modified = false;
      file.aiNewUntilViewed = true;
      if (op.reason) file.reason = op.reason;
    } else if (action === "rename") {
      if (!op.newPath || validatePath(op.newPath)) throw new Error(`Invalid rename target: ${op.newPath || "empty"}`);
      renamePath(candidate, op.path, op.newPath);
    } else if (action === "delete") {
      deletePath(candidate, op.path);
    } else {
      throw new Error(`Unknown AI operation: ${action}`);
    }
  }

  const limitError = validateProject(candidate);
  if (limitError) throw new Error(limitError);

  candidate.updatedAt = Math.max(Date.now(), Number(project.updatedAt || 0) + 1);
  candidate.testResults = null;
  candidate.testSourceHash = "";
  candidate.auditFindings = [];
  candidate.auditSourceHash = "";
  candidate.history ||= [];
  candidate.history.unshift({ tree: draft?.baselineTree || JSON.stringify(project.tree), savedAt: candidate.updatedAt, reason: "AI batch" });
  candidate.history = candidate.history.slice(0, 10);

  const saved = await storage.projects.save(candidate);
  if (!saved) throw new Error("Browser storage did not confirm the saved code.");

  project.tree = candidate.tree;
  project.source = candidate.source;
  project.testResults = null;
  project.testSourceHash = "";
  project.auditFindings = [];
  project.auditSourceHash = "";
  project.history = candidate.history;
  project.updatedAt = candidate.updatedAt;
  project.generationDraft = { requestId: draft?.requestId || requestId || "", status: "saved", raw: "", files: {}, activeFile: "", baselineTree: "", error: null };
  globalThis.window?.dispatchEvent?.(new CustomEvent("gooseyard:source-changed", { detail: { project } }));
  globalThis.window?.dispatchEvent?.(new CustomEvent("gooseyard:draft-changed", { detail: { project, draft: project.generationDraft } }));
  return project;
}

// A draft left in "completed"/"saving" after a reload means the save never finished.
// Mark it failed so it cannot block Test/Audit/Deploy forever.
export function recoverInterruptedDrafts(project) {
  const draft = project?.generationDraft;
  if (!draft || (draft.status !== "completed" && draft.status !== "saving")) return false;
  draft.status = "failed";
  draft.error = { code: "interrupted", message: "The previous save was interrupted. Discard the draft or retry." };
  return true;
}
