export function cycleTab(project, direction = 1) {
  const tabs = project.tree?.openTabs || [];
  if (!tabs.length) return null;
  const currentIndex = tabs.findIndex((tab) => tab.active);
  const next = (currentIndex + direction + tabs.length) % tabs.length;
  tabs.forEach((tab) => (tab.active = false));
  tabs[next].active = true;
  return tabs[next];
}

export function bindEditorKeys(project, editor) {
  window.addEventListener("keydown", (event) => {
    const modifier = event.ctrlKey || event.metaKey;
    if (modifier && event.key.toLowerCase() === "w") {
      event.preventDefault();
      const active = (project.tree.openTabs || []).find((tab) => tab.active);
      if (active) editor.closeFile(project, active.path);
    }
    if (modifier && event.key === "Tab") {
      event.preventDefault();
      const tab = cycleTab(project, event.shiftKey ? -1 : 1);
      if (tab) {
        const file = project.tree.files.find((item) => item.path === tab.path);
        editor.showFile(file);
      }
    }
  });
}
