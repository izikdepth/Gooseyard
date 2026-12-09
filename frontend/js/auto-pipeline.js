// Post-generation pipeline: surface server analysis/test results and run the
// AI audit automatically with the same credentials the generation used.
import { chat } from "./api.js?v=20261209-v41";
import { isBackendFailure } from "./backend-errors.js";
import * as storage from "./storage.js";
import { sourceHash } from "./source-state.js";
import { isTestFile, primaryContractFile } from "./files/model.js?v=20261205-v12";

const AUDIT_PROMPT_HEADER = `Audit the following Gno smart contract source as a security reviewer.
Return ONLY valid JSON in this exact shape:
{"findings":[{"severity":"critical|high|medium|low|info","title":"short title","description":"specific explanation","line":12,"suggested_fix":"recommended fix"}]}
Use line 0 if no line is known. Do not include markdown fences or any text outside the JSON object.

Source:
`;

export function extractFindings(raw) {
  let text = String(raw || "").trim();
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) text = fenced[1].trim();
  // Reasoning models may wrap output in <think> blocks.
  const think = text.match(/<\/think>/i);
  if (think) text = text.slice(think.index + think[0].length).trim();
  text = text.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();

  try {
    const parsed = JSON.parse(text);
    if (Array.isArray(parsed.findings)) return parsed.findings;
  } catch (_error) {
    // If the model ignores the JSON instruction, show its output safely as one info finding.
  }

  if (!text) return [];
  return [
    {
      severity: "info",
      title: "AI review summary",
      description: text,
      line: 0,
      suggested_fix: "Review the summary and verify recommendations manually.",
    },
  ];
}

// Summarize the planning-phase analysis for the console: prefer the parsed
// "understanding" field from the plan JSON over raw text.
export function summarizeAnalysis(raw) {
  let text = String(raw || "").trim();
  const think = text.match(/<\/think>/i);
  if (think) text = text.slice(think.index + think[0].length).trim();
  text = text.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  try {
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start >= 0 && end > start) {
      const parsed = JSON.parse(text.slice(start, end + 1));
      if (parsed.understanding) return parsed.understanding;
    }
  } catch (_error) {
    // Fall back to the cleaned first paragraph below.
  }
  const firstLine = text.split("\n").find((line) => line.trim() && !line.trim().startsWith("```"));
  return firstLine ? firstLine.slice(0, 160) : "";
}

export async function runAutoAudit({ project, consolePanel, provider, apiKey, model }) {
  const primary = primaryContractFile(project);
  if (!primary?.content || isTestFile(primary.path)) {
    consolePanel?.add("Audit", "No Gno file to audit.", "warning");
    return null;
  }
  const testFiles = (project.tree?.files || [])
    .filter((f) => isTestFile(f.path) && /\.gno$/i.test(f.path))
    .map((f) => `// --- ${f.path} ---\n${f.content}`)
    .join("\n\n");
  const auditBody = testFiles
    ? `${primary.content}\n\nCompanion Unit Tests (reference only; report line numbers against ${primary.path}):\n${testFiles}`
    : primary.content;
  consolePanel?.add("Audit", `Running AI audit on ${primary.path}…`, "running");
  try {
    const response = await chat({ provider, api_key: apiKey, model: model || "", prompt: AUDIT_PROMPT_HEADER + auditBody });
    const findings = extractFindings(response.message);
    project.auditFindings = findings.map((finding, index) => ({
      ...finding,
      id: finding.id || `finding-${index}-${Number(finding.line) || 0}-${String(finding.title || "").slice(0, 20)}`,
      path: primary.path,
    }));
    project.auditSourceHash = sourceHash(primary.content);
    project.auditRanAt = Date.now();
    project.updatedAt = Date.now();
    await storage.projects.save(project);
    const open = findings.length;
    consolePanel?.add(
      "Audit",
      open ? `${open} finding${open === 1 ? "" : "s"} recorded — see the Audit tab` : "No findings returned",
      open ? "warning" : "success",
    );
    window.dispatchEvent(new CustomEvent("gooseyard:source-changed"));
    return findings;
  } catch (error) {
    consolePanel?.add(
      "Audit",
      isBackendFailure(error) ? "Can't reach the backend for the audit." : error.message,
      "error",
    );
    return null;
  }
}
