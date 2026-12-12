// Unified top-layer toast helper backed by #toast-region[popover="manual"].
export function showToast({
  id = "",
  className = "toast",
  message = "",
  actionLabel = "",
  onAction = null,
  linkHref = "",
  linkLabel = "",
  onLinkClick = null,
  dismissLabel = "",
  durationMs = 2600,
  role = "",
} = {}) {
  const region = document.querySelector("#toast-region");
  if (!region) return () => {};
  if (id) document.querySelector(`#${CSS.escape(id)}`)?.remove();

  const toast = document.createElement("div");
  if (id) toast.id = id;
  toast.className = className;
  if (role) toast.setAttribute("role", role);

  const textSpan = document.createElement("span");
  textSpan.textContent = message;
  toast.append(textSpan);

  const dismiss = () => {
    window.clearTimeout(timer);
    toast.remove();
    if (!region.children.length && typeof region.hidePopover === "function") {
      try { if (region.matches(":popover-open")) region.hidePopover(); } catch {}
    }
  };

  if (linkHref && linkLabel) {
    const link = document.createElement("a");
    link.href = linkHref;
    link.textContent = ` ${linkLabel}`;
    if (onLinkClick) link.addEventListener("click", (e) => onLinkClick(e, dismiss));
    toast.append(link);
  }
  if (actionLabel && onAction) {
    let acted = false;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = actionLabel;
    btn.addEventListener("click", async () => {
      if (acted) return;
      acted = true;
      dismiss();
      await onAction();
    });
    toast.append(btn);
  }
  if (dismissLabel) {
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "toast-dismiss";
    closeBtn.setAttribute("aria-label", dismissLabel);
    closeBtn.textContent = "×";
    closeBtn.addEventListener("click", dismiss);
    toast.append(closeBtn);
  }

  region.append(toast);
  if (typeof region.showPopover === "function") {
    try { if (!region.matches(":popover-open")) region.showPopover(); } catch {}
  }
  const timer = durationMs > 0 ? window.setTimeout(dismiss, durationMs) : 0;
  return dismiss;
}
