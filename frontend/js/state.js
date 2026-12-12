import * as storage from "./storage.js";

// Browser-local state for projects and settings. AI keys are never stored here.
const PROJECTS_KEY = "gooseyard.projects";

export async function loadProjects() {
  return storage.projects.list();
}

export async function saveProjects(projects) {
  for (const project of projects) await storage.projects.save(project);
}

export async function loadSettings() {
  return {
    network: await storage.get("settings.network", "testnet"),
    wallet: await storage.get("wallet.wasConnectedAddress", ""),
  };
}

export async function saveSettings(settings) {
  if (settings.network === "testnet" || settings.network === "mainnet") {
    await storage.set("settings.network", settings.network);
  }
  await storage.set("wallet.wasConnectedAddress", settings.wallet || "");
}

export function createProject(name) {
  const now = Date.now();
  return {
    id: String(now),
    name: name.trim() || "Untitled project",
    prompt: "",
    source: "",
    testResults: null,
    auditFindings: [],
    deployHistory: [],
    history: [],
    tree: { files: [], folders: [], expandedFolders: [""] },
    openTabs: [],
    testRanAt: 0,
    testSourceHash: "",
    auditRanAt: 0,
    auditSourceHash: "",
    findingStatuses: {},
    stage: "create",
    updatedAt: now,
  };
}

export function removeProjectFromList(projects, deletedId, activeProjectId) {
  const remaining = (Array.isArray(projects) ? projects : []).filter(
    (item) => item?.id !== deletedId,
  );
  const deletedWasActive = activeProjectId === deletedId;
  const nextActiveProject = deletedWasActive
    ? remaining[0] || null
    : remaining.find((item) => item?.id === activeProjectId) || remaining[0] || null;
  return { remaining, deletedWasActive, nextActiveProject };
}
