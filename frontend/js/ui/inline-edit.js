// Inline text editing helper for file, folder, and project names.
export function startInlineEdit({
  target,
  initialValue = "",
  ariaLabel = "Edit name",
  selectStem = false,
  allowUnchanged = false,
  className = "inline-rename-input",
  onCommit,
  onCancel,
}) {
  if (!target || !target.parentElement) return null;
  const existing = target.parentElement.querySelector(":scope > input.inline-rename-input");
  if (existing) {
    existing.focus();
    return existing;
  }

  const input = document.createElement("input");
  input.type = "text";
  input.className = className;
  input.value = initialValue;
  input.setAttribute("aria-label", ariaLabel);
  input.autocomplete = "off";
  input.autocapitalize = "none";
  input.spellcheck = false;

  target.hidden = true;
  target.after(input);

  let settled = false;
  const cleanup = () => {
    input.remove();
    target.hidden = false;
  };

  const finish = async (commit) => {
    if (settled) return;
    settled = true;
    const raw = input.value;
    cleanup();
    const trimmed = raw.trim();
    if (!commit || !trimmed || (!allowUnchanged && trimmed === initialValue)) {
      await onCancel?.();
      return;
    }
    try {
      const ok = await onCommit?.(trimmed);
      if (ok === false) await onCancel?.();
    } catch (_error) {
      await onCancel?.();
    }
  };

  const stopBubble = (event) => event.stopPropagation();
  input.addEventListener("pointerdown", stopBubble);
  input.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
  });
  input.addEventListener("dblclick", stopBubble);
  input.addEventListener("keydown", (event) => {
    event.stopPropagation();
    if (event.key === "Enter") {
      event.preventDefault();
      if (event.isComposing || event.keyCode === 229) return;
      finish(true);
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      finish(false);
    }
  });
  input.addEventListener("blur", () => finish(true));

  input.focus();
  if (selectStem) {
    const dot = initialValue.lastIndexOf(".");
    if (dot > 0) input.setSelectionRange(0, dot);
    else input.select();
  } else {
    input.select();
  }
  return input;
}
