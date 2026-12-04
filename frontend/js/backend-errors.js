export function isBackendFailure(error) {
  return Boolean(error?.offline);
}

export function offlineMessage() {
  return "Can't reach the backend. Please try again in a moment.";
}

export function copyErrorDetails(error) {
  const technical =
    error?.technical || error?.message || String(error || "Unknown error");
  return navigator.clipboard
    ?.writeText(technical)
    .catch(() => false)
    .then(() => true)
    .catch(() => false);
}

export function showBackendFailure(container, error) {
  const existing = container.querySelector(".backend-failure-inline");
  if (existing) existing.remove();

  const inline = document.createElement("div");
  inline.className = "backend-failure-inline";
  inline.setAttribute("role", "alert");

  const message = document.createElement("span");
  message.textContent = offlineMessage();
  const copy = document.createElement("button");
  copy.type = "button";
  copy.className = "button button-ghost button-small copy-error-details";
  copy.textContent = "Copy error details";
  copy.addEventListener("click", async () => {
    await copyErrorDetails(error);
  });
  inline.append(message, copy);

  const target =
    container.querySelector(
      ".inline-status, .test-results, .audit-results, .deploy-result",
    ) || container;
  target.prepend(inline);

  window.dispatchEvent(
    new CustomEvent("gooseyard:toast", {
      detail: `${offlineMessage()} Copy error details in the inline message.`,
    }),
  );
}
