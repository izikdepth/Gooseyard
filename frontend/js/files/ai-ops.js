import * as storage from "../storage.js";
import {
  ensureTree,
  validatePath,
  validateProject,
  upsertFile,
  deleteFile,
  renamePath,
  getFile,
} from "./model.js?v=20261205-v12";

export function adaptLegacyGeneration(result) {
  // TODO(BACKEND): remove this adapter once /api/contracts/generate returns { operations: [...] }.
  // The current backend only returns source:string, so one blob becomes a proposed create/update.
  const source = typeof result?.source === "string" ? result.source : "";
  if (!source) return [];
  return [
    {
      action: "update",
      path: "realm.gno",
      content: source,
      reason: "Generated contract draft from the legacy single-source response",
    },
  ];
}

export function validateOperations(project, operations) {
  if (!Array.isArray(operations))
    return "AI output must be an operations array.";
  const allowed = new Set(["create", "update", "rename", "delete"]);
  for (const op of operations) {
    if (!op || !allowed.has(op.action) || typeof op.path !== "string")
      return "AI operation is invalid.";
    const pathError = validatePath(op.path);
    if (pathError) return pathError;
    if (
      (op.action === "create" || op.action === "update") &&
      typeof op.content !== "string"
    )
      return `AI operation ${op.path} needs text content.`;
  }
  return null;
}

export async function applyOperations(project, operations, review) {
  ensureTree(project);
  const error = validateOperations(project, operations);
  if (error) throw new Error(error);
  const before = JSON.stringify(project.tree);
  const beforeTabs = JSON.stringify(project.openTabs || []);
  const reviewQueue = [];
  try {
  for (const op of operations) {
    if (op.action === "create") {
      upsertFile(project, op.path, op.content, "ai");
      const file = getFile(project, op.path);
      if (file) {
        file.reason = op.reason || "";
        file.aiNewUntilViewed = true;
      }
    } else if (op.action === "update") {
      const file = getFile(project, op.path);
      if (file && file.modified)
        reviewQueue.push({
          op,
          original: file.content,
          proposed: op.content,
          file,
        });
      else if (file) upsertFile(project, op.path, op.content, "ai");
      else upsertFile(project, op.path, op.content, "ai");
    } else if (op.action === "rename") {
      if (typeof op.newPath !== "string")
        throw new Error("Rename operation needs newPath.");
      const pathError = validatePath(op.newPath);
      if (pathError) throw new Error(pathError);
      renamePath(project, op.path, op.newPath);
    } else if (op.action === "delete") {
      const file = getFile(project, op.path);
      if (file?.modified)
        reviewQueue.push({
          op,
          original: file.content,
          proposed: "",
          file,
          delete: true,
        });
      else deleteFile(project, op.path);
    }
  }
  const limitError = validateProject(project);
  if (limitError) throw new Error(limitError);
  } catch (error) {
    project.tree = JSON.parse(before);
    project.openTabs = JSON.parse(beforeTabs);
    throw error;
  }
  project.history ||= [];
  project.history.unshift({
    tree: before,
    savedAt: Date.now(),
    reason: "AI batch",
  });
  project.history = project.history.slice(0, 10);
  project.updatedAt = Date.now();
  await storage.projects.save(project);
  if (reviewQueue.length && review) await review(reviewQueue);
  return reviewQueue;
}

export async function undoLastAI(project) {
  ensureTree(project);
  const change = (project.history || [])[0];
  if (!change?.tree) return false;
  project.tree = JSON.parse(change.tree);
  project.history = project.history.slice(1);
  project.updatedAt = Date.now();
  await storage.projects.save(project);
  return true;
}
