import { icon } from "../icons.js";

async function writeToClipboard(text) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (_error) {}
  }
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  textarea.style.pointerEvents = "none";
  document.body.appendChild(textarea);
  textarea.select();
  let copied = false;
  try {
    copied = document.execCommand("copy");
  } catch (_error) {
    copied = false;
  }
  textarea.remove();
  return copied;
}

const MAX_CONSOLE_ENTRIES = 300;

export class WorkspaceConsole {
  constructor(container) {
    this.container = container;
    this.entries = [];
    this.active = "Console";
    this.copyTimer = null;
  }
  _buildEntryRow(entry) {
    const row = document.createElement("div");
    row.className = `console-entry ${entry.kind}`;
    const time = document.createElement("time");
    time.textContent = entry.time;
    const text = document.createElement("span");
    text.textContent = entry.fileLine
      ? `${entry.fileLine}: ${entry.message}`
      : entry.message;
    if (entry.fileLine) {
      text.tabIndex = 0;
      text.className = "console-clickable";
      const open = () =>
        window.dispatchEvent(
          new CustomEvent("gooseyard:open-location", {
            detail: {
              path: entry.fileLine.split(":")[0],
              line: Number(entry.fileLine.split(":")[1]) || 1,
            },
          }),
        );
      text.onclick = open;
      text.onkeydown = (e) => { if (e.key === "Enter") open(); };
    }
    row.append(time, text);
    return row;
  }
  mount() {
    this.container.innerHTML = `<div class="console-header"><div class="console-tabs" role="tablist"><button type="button" data-console="Console">Console</button><button type="button" data-console="Tests">Tests</button><button type="button" data-console="Problems">Problems</button></div><div><button type="button" id="console-copy" aria-label="Copy console">Copy</button><button type="button" id="console-toggle" aria-label="Collapse console" title="Collapse console"></button></div></div><div id="console-content" role="tabpanel" tabindex="0" aria-label="Console output"></div>`;
    const toggle = this.container.querySelector("#console-toggle");
    toggle.append(icon("chevron", 14));
    toggle.addEventListener("click", () => {
      const collapsed = this.container.classList.toggle("collapsed");
      toggle.setAttribute("aria-label", collapsed ? "Expand console" : "Collapse console");
      toggle.setAttribute("title", collapsed ? "Expand console" : "Collapse console");
      toggle.style.transform = collapsed ? "rotate(180deg)" : "";
    });
    this.container.querySelectorAll("[data-console]").forEach(
      (b) =>
        (b.onclick = () => {
          this.active = b.dataset.console;
          this.render();
        }),
    );
    const copyButton = this.container.querySelector("#console-copy");
    copyButton.onclick = async () => {
      const visible = this.entries.filter(
        (e) => this.active === "Console" || e.tab === this.active,
      );
      const list = visible.length ? visible : this.entries;
      const text = list
        .map((e) => `${e.time} ${e.tab}: ${e.fileLine ? `${e.fileLine}: ` : ""}${e.message}`)
        .join("\n");
      if (!text) {
        window.dispatchEvent(new CustomEvent("gooseyard:toast", { detail: "Nothing to copy" }));
        return;
      }
      const ok = await writeToClipboard(text);
      window.clearTimeout(this.copyTimer);
      copyButton.textContent = ok ? "Copied" : "Failed";
      window.dispatchEvent(
        new CustomEvent("gooseyard:toast", {
          detail: ok ? "Console output copied" : "Could not copy console output",
        }),
      );
      this.copyTimer = window.setTimeout(() => {
        if (copyButton.isConnected) copyButton.textContent = "Copy";
      }, 1600);
    };
    this.render();
  }
  add(tab, message, kind = "info", fileLine = null) {
    const entry = {
      tab,
      message: typeof message === "string" ? message : String(message),
      kind,
      fileLine,
      time: new Date().toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      }),
    };
    this.entries.push(entry);
    const trimmed = this.entries.length > MAX_CONSOLE_ENTRIES;
    if (trimmed) this.entries = this.entries.slice(-MAX_CONSOLE_ENTRIES);

    const host = this.container.querySelector("#console-content");
    if (!host || trimmed) {
      this.render();
      return;
    }
    if (this.active === "Console" || entry.tab === this.active) {
      const wasNearBottom = host.scrollHeight - host.scrollTop - host.clientHeight <= 24;
      host.append(this._buildEntryRow(entry));
      if (wasNearBottom) host.scrollTop = host.scrollHeight;
    }
  }
  clear(tab) {
    this.entries = this.entries.filter((e) => e.tab !== tab);
    this.render();
  }
  render() {
    if (!this.container.querySelector("#console-content")) this.mount();
    this.container
      .querySelectorAll("[data-console]")
      .forEach((b) =>
        b.classList.toggle("active", b.dataset.console === this.active),
      );
    const host = this.container.querySelector("#console-content");
    const wasNearBottom =
      host.scrollHeight - host.scrollTop - host.clientHeight <= 24;
    const frag = document.createDocumentFragment();
    for (const entry of this.entries) {
      if (this.active === "Console" || entry.tab === this.active) {
        frag.append(this._buildEntryRow(entry));
      }
    }
    host.replaceChildren(frag);
    if (wasNearBottom) {
      host.scrollTop = host.scrollHeight;
    }
  }
}
