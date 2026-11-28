export function icon(name, size = 18) {
  const icons = {
    files: '<path d="M3 6.5h7l2 2h9v10H3z"/><path d="M3 6.5v12"/>',
    search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5 21 21"/>',
    test: '<path d="M7 3h10l2 2v14H5V5z"/><path d="M8 12l2.5 2.5L16 9"/>',
    audit: '<circle cx="12" cy="12" r="9"/><path d="M12 8v5l3 2"/>',
    deploy: '<path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/>',
    settings:
      '<circle cx="12" cy="12" r="3"/><path d="M19 12a7 7 0 0 0-.1-1l2-1.5-2-3.4-2.4 1A8 8 0 0 0 15 6l-.4-2.6h-4L10 6a8 8 0 0 0-1.7.9l-2.4-1-2 3.4 2 1.5a7 7 0 0 0 0 2l-2 1.5 2 3.4 2.4-1A8 8 0 0 0 10 18l.4 2.6h4L15 18a8 8 0 0 0 1.7-.9l2.4 1 2-3.4-2-1.5c.1-.4.1-.8.1-1.2Z"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    folder: '<path d="M3 6.5h7l2 2h9v10H3z"/>',
    upload: '<path d="M12 16V4"/><path d="m7 9 5-5 5 5"/><path d="M5 20h14"/>',
    download:
      '<path d="M12 4v12"/><path d="m7 11 5 5 5-5"/><path d="M5 20h14"/>',
    collapse: '<path d="M4 7h16M4 12h16M4 17h16"/>',
    chevron: '<path d="m9 18 6-6-6-6"/>',
    close: '<path d="M6 6l12 12M18 6 6 18"/>',
    more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
    menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
    copy: '<rect x="8" y="8" width="11" height="11" rx="2"/><path d="M16 8V5H5v11h3"/>',
  };
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.5");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.innerHTML = icons[name] || icons.files;
  return svg;
}
export function shortcutLabel(shortcut) {
  const mac = /Mac|iPhone|iPad/.test(navigator.platform);
  return mac
    ? shortcut.replace(/Ctrl/g, "⌘").replace(/Shift/g, "⇧")
    : shortcut.replace(/Ctrl/g, "Ctrl").replace(/Shift/g, "Shift");
}
