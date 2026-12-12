// Shared accessible native <dialog> helpers replacing browser confirm()/prompt().
import { icon } from "../icons.js";

export function enableLightDismiss(dialog, closeValue = "") {
  if ("closedBy" in HTMLDialogElement.prototype) return;
  const outside = (e) => {
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  let pressedOutside = false;
  dialog.addEventListener("pointerdown", (e) => { pressedOutside = outside(e); });
  dialog.addEventListener("pointerup", (e) => {
    if (pressedOutside && outside(e)) dialog.close(closeValue);
    pressedOutside = false;
  });
}

function openDialog({
  title,
  message = "",
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  tone = "primary",
  prompt = null,
}) {
  return new Promise((resolve) => {
    document.querySelector("dialog.confirm-dialog")?.remove();
    const titleId = `confirm-dialog-title-${Date.now()}`;
    const dialog = document.createElement("dialog");
    dialog.className = "confirm-dialog";
    dialog.setAttribute("closedby", "any");
    dialog.setAttribute("aria-labelledby", titleId);
    dialog.innerHTML = `
      <form method="dialog" class="confirm-dialog-card">
        <header class="confirm-dialog-header">
          <h1 id="${titleId}"></h1>
          <button type="submit" value="cancel" class="icon-button" aria-label="Close dialog" title="Close (Esc)"></button>
        </header>
        <div class="confirm-dialog-body"></div>
        <footer class="confirm-dialog-actions">
          <button type="submit" value="cancel" class="button button-secondary"></button>
          <button type="submit" value="confirm" class="button ${tone === "danger" ? "button-danger" : "button-primary"}"></button>
        </footer>
      </form>
    `;
    dialog.querySelector(`#${titleId}`).textContent = title;
    dialog.querySelector('button[aria-label="Close dialog"]').append(icon("close", 16));
    const [cancelBtn, confirmBtn] = dialog.querySelectorAll(".confirm-dialog-actions button");
    cancelBtn.textContent = cancelLabel;
    confirmBtn.textContent = confirmLabel;

    const body = dialog.querySelector(".confirm-dialog-body");
    if (message) {
      const p = document.createElement("p");
      p.className = "confirm-dialog-message";
      p.textContent = message;
      body.append(p);
    }

    let input = null;
    if (prompt) {
      const wrap = document.createElement("div");
      wrap.className = "field-stack";
      const inputId = `confirm-dialog-input-${Date.now()}`;
      if (prompt.label) {
        const lbl = document.createElement("label");
        lbl.htmlFor = inputId;
        lbl.textContent = prompt.label;
        wrap.append(lbl);
      }
      input = document.createElement("input");
      input.id = inputId;
      input.type = prompt.password ? "password" : "text";
      if (prompt.password) input.autocomplete = "off";
      input.className = "form-control";
      input.placeholder = prompt.placeholder || "";
      input.value = prompt.initialValue || "";
      input.autofocus = true;
      const err = document.createElement("p");
      err.className = "confirm-dialog-error";
      err.setAttribute("role", "alert");
      err.hidden = true;
      wrap.append(input, err);
      body.append(wrap);
      confirmBtn.addEventListener("click", (e) => {
        const val = input.value.trim();
        if ((prompt.required && !val) || (prompt.expectedValue && input.value !== prompt.expectedValue)) {
          e.preventDefault();
          err.textContent = prompt.expectedValue
            ? `Type ${prompt.expectedValue} to confirm.`
            : "This field is required.";
          err.hidden = false;
          input.focus();
        }
      });
    } else {
      cancelBtn.autofocus = true;
    }

    enableLightDismiss(dialog, "cancel");
    document.body.append(dialog);
    dialog.addEventListener("close", () => {
      const ok = dialog.returnValue === "confirm";
      const value = input ? input.value.trim() : ok;
      dialog.returnValue = "";
      dialog.remove();
      resolve(prompt ? (ok ? value : null) : ok);
    });
    dialog.showModal();
  });
}

export function openConfirmDialog(options = {}) {
  return openDialog({ title: "Confirm action", tone: "danger", ...options, prompt: null });
}

export function openPromptDialog({ label = "", placeholder = "", initialValue = "", required = false, password = false, expectedValue = "", ...rest } = {}) {
  return openDialog({ title: "Enter details", tone: "primary", ...rest, prompt: { label, placeholder, initialValue, required, password, expectedValue } });
}
