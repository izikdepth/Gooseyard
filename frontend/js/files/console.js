import { icon } from "../icons.js";

export class WorkspaceConsole {
  constructor(container) {
    this.container = container;
    this.entries = [];
    this.active = "Console";
  }
  mount() {
    this.container.innerHTML = `<div class="console-header"><div class="console-tabs" role="tablist"><button data-console="Console">Console</button><button data-console="Tests">Tests</button><button data-console="Problems">Problems</button></div><div><button id="console-copy" aria-label="Copy console">Copy</button><button id="console-toggle" aria-label="Collapse console" title="Collapse console"></button></div></div><div id="console-content" role="tabpanel" tabindex="0" aria-label="Console output"></div>`;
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
    this.container.querySelector("#console-copy").onclick = () =>
      navigator.clipboard?.writeText(
        this.entries.map((e) => `${e.time} ${e.tab}: ${e.message}`).join("\n"),
      );
    this.render();
  }
  add(tab, message, kind = "info", fileLine = null) {
    this.entries.push({
      tab,
      message: typeof message === "string" ? message : String(message),
      kind,
      fileLine,
      time: new Date().toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      }),
    });
    this.render();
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
    host.replaceChildren();
    for (const entry of this.entries.filter(
      (e) => this.active === "Console" || e.tab === this.active,
    )) {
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
        text.onkeydown = (e) => {
          if (e.key === "Enter") open();
        };
      }
      row.append(time, text);
      host.append(row);
    }
    if (wasNearBottom) {
      host.scrollTop = host.scrollHeight;
    }
  }
}
