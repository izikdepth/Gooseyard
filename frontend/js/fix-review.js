// Review an AI proposed source change before it can modify the editor.
import { requestContractFix } from "./api.js";

export async function openFixReview({ project, source, file, finding, testFailure }) {
  const affectedCode = source.value;
  const filePath = file?.path || "realm.gno";
  const payload = {
    projectId: project.id,
    packagePath: project.packagePath || "",
    path: filePath,
    fullFile: affectedCode,
    affectedCode: affectedCode,
    finding: finding || null,
    testFailure: testFailure || null,
  };

  const backdrop = document.createElement("div");
  backdrop.className = "fix-review-backdrop";
  backdrop.innerHTML =
    '<div class="fix-review" role="dialog" aria-modal="true" aria-labelledby="fix-review-title"><div class="fix-review-header"><h2 id="fix-review-title">Fix with AI</h2><button id="close-fix-review" class="icon-button" type="button" aria-label="Close proposed fix">×</button></div><div id="fix-diff" class="diff-grid"><textarea id="fix-original" aria-label="Original source" readonly></textarea><textarea id="fix-proposed" aria-label="Proposed source"></textarea></div><div class="fix-review-actions"><button id="reject-fix" class="button button-secondary" type="button">Reject</button><button id="accept-fix" class="button button-primary" type="button">Accept</button></div></div>';
  document.body.appendChild(backdrop);
  const original = backdrop.querySelector("#fix-original");
  const proposed = backdrop.querySelector("#fix-proposed");
  original.value = affectedCode;
  proposed.value = "Waiting for the fix-patch adapter…";

  function close() {
    backdrop.remove();
  }
  backdrop.querySelector("#close-fix-review").addEventListener("click", close);
  backdrop.querySelector("#reject-fix").addEventListener("click", close);
  backdrop.addEventListener("keydown", (event) => {
    if (event.key === "Escape") close();
  });

  try {
    const response = await requestContractFix(payload);
    proposed.value =
      typeof response.proposedSource === "string"
        ? response.proposedSource
        : affectedCode;
  } catch (error) {
    proposed.value = `No proposed change.

${error.message}

Assumed adapter response: { proposedSource: string, explanation?: string }`;
  }

  backdrop.querySelector("#accept-fix").addEventListener("click", () => {
    if (
      proposed.value === affectedCode ||
      proposed.value.startsWith("No proposed change.")
    )
      return;
    // Write the accepted fix back to the project file, not just the textarea.
    if (file) {
      file.content = proposed.value;
      file.modified = true;
      file.updatedAt = Date.now();
    }
    project.updatedAt = Date.now();
    source.value = proposed.value;
    source.dispatchEvent(new Event("input", { bubbles: true }));
    if (finding) {
      project.findingStatuses = project.findingStatuses || {};
      project.findingStatuses[finding.id] = "fix applied, unverified";
    }
    close();
    window.dispatchEvent(
      new CustomEvent("gooseyard:toast", {
        detail: "Accepted change applied. Re-run tests and audit.",
      }),
    );
  });
}
