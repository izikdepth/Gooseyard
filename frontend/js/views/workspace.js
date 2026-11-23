import { checkBackend } from '../api.js';
import { createProject } from '../state.js';
import { navigate } from '../router.js';
import { renderCreate } from './create.js';
import { renderTest } from './test.js';
import { renderAudit } from './audit.js';
import { renderDeploy } from './deploy.js';
import { mountWalletHeader } from '../ui/wallet-header.js';
import * as storage from '../storage.js';

export async function renderWorkspace(app, projectId) {
  let projects = await storage.projects.list();
  let project = projects.find((item) => item.id === projectId);

  if (!project) {
    if (projects.length === 0) {
      project = createProject('Cosmic Vault');
      projects = [project];
      await storage.projects.save(project);
    } else {
      project = projects[0];
    }
  }

  app.innerHTML = `
    <div class="workspace-shell">
      <aside class="workspace-sidebar" id="workspace-sidebar" aria-label="Workspace navigation">
        <div class="sidebar-brand-row"><a class="brand" href="#/"><span class="brand-mark" aria-hidden="true">N</span><span>Nubia</span></a><button id="close-sidebar" class="icon-button mobile-only" type="button" aria-label="Close sidebar">×</button></div>
        <div class="workspace-control"><button id="new-project" class="button button-secondary new-project-button" type="button"><span aria-hidden="true">＋</span> New project</button></div>
        <div class="sidebar-section-title"><span>Projects</span><span id="project-count">${projects.length}</span></div>
        <nav id="project-list" class="project-list" aria-label="Projects"></nav>
        <div class="sidebar-bottom"><button id="command-menu" class="sidebar-link" type="button"><span>⌘</span> Command menu <kbd>Ctrl K</kbd></button><a class="sidebar-link" href="#/settings"><span>⚙</span> Settings</a><div id="sidebar-health" class="sidebar-health"><span class="status-dot"></span><span>Checking backend…</span></div></div>
      </aside>
      <main class="workspace-main">
        <header class="workspace-header"><button id="open-sidebar" class="icon-button mobile-only" type="button" aria-label="Open sidebar">☰</button><div class="project-heading"><span class="stage-status-dot"></span><div><span class="project-breadcrumb">Projects /</span><h1 id="project-title"></h1></div></div><div class="workspace-actions"><span id="save-status" class="save-status">Saved locally</span><div id="wallet-header-controls" class="wallet-header-controls"></div><button id="project-menu" class="icon-button" type="button" aria-label="Project menu" title="Project actions">•••</button></div></header>
        <nav class="stage-tabs" aria-label="Contract stages"><button class="stage-tab active" data-stage="create" type="button"><span>01</span>Create</button><button class="stage-tab" data-stage="test" type="button"><span>02</span>Test</button><button class="stage-tab" data-stage="audit" type="button"><span>03</span>Audit</button><button class="stage-tab" data-stage="deploy" type="button"><span>04</span>Deploy</button></nav>
        <section id="stage-content" class="stage-content" aria-live="polite"></section>
      </main>
    </div>
    <div id="project-actions-menu" class="context-menu" hidden><button type="button" data-action="rename">Rename project</button><button class="danger" type="button" data-action="delete">Delete project</button></div>
  `;

  mountWalletHeader(document.querySelector('#wallet-header-controls'));

  const title = document.querySelector('#project-title');
  title.textContent = project.name;
  document.title = `${project.name} — Nubia`;

  renderProjectList(projects, project.id);

  document.querySelector('#project-title').addEventListener('dblclick', () => renameProject(project));
  document.querySelector('#new-project').addEventListener('click', () => {
    const name = window.prompt('Project name', 'Untitled contract');
    if (name === null) return;
    const newProject = createProject(name);
    projects.push(newProject);
    storage.projects.save(newProject).catch(() => {});
    navigate(`/app/project/${newProject.id}`);
  });

  document.querySelector('#project-menu').addEventListener('click', (event) => {
    const menu = document.querySelector('#project-actions-menu');
    const rect = event.currentTarget.getBoundingClientRect();
    menu.style.top = `${rect.bottom + 6}px`;
    menu.style.right = '18px';
    menu.hidden = false;
  });

  document.querySelector('#project-actions-menu').addEventListener('click', (event) => {
    const action = event.target.dataset.action;
    if (!action) return;
    event.currentTarget.hidden = true;
    if (action === 'rename') renameProject(project);
    if (action === 'delete') deleteProject(project);
  });

  document.querySelectorAll('.stage-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      project.stage = tab.dataset.stage;
      storage.projects.save(project).catch(() => {});
      setActiveStage(tab.dataset.stage);
    });
  });

  document.querySelector('#open-sidebar').addEventListener('click', () => document.querySelector('#workspace-sidebar').classList.add('open'));
  document.querySelector('#close-sidebar').addEventListener('click', () => document.querySelector('#workspace-sidebar').classList.remove('open'));

  document.querySelector('#command-menu').addEventListener('click', openCommandPalette);
  window.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      openCommandPalette(projects);
    }
  });

  checkBackend().then(() => {
    const health = document.querySelector('#sidebar-health');
    health.className = 'sidebar-health connected';
    health.innerHTML = '<span class="status-dot"></span><span>Backend connected</span>';
  }).catch((error) => {
    const health = document.querySelector('#sidebar-health');
    health.className = 'sidebar-health error';
    health.innerHTML = '<span class="status-dot"></span><span></span>';
    health.lastElementChild.textContent = error.message;
  });

  setActiveStage(project.stage || 'create');

  storage.set('activity.lastProjectId', project.id);

  function renameProject(target) {
    const name = window.prompt('Rename project', target.name);
    if (!name || !name.trim()) return;
    target.name = name.trim();
    target.updatedAt = Date.now();
    storage.projects.save(target).catch(() => {});
    title.textContent = target.name;
    renderProjectList(projects, target.id);
  }

  function deleteProject(target) {
    if (!window.confirm(`Delete “${target.name}”?`)) return;
    let undone = false;
    const toast = document.createElement('div');
    toast.className = 'toast project-delete-toast';
    toast.textContent = `Deleted “${target.name}”`;
    const undo = document.createElement('button');
    undo.type = 'button';
    undo.textContent = 'Undo';
    undo.addEventListener('click', () => { undone = true; toast.remove(); });
    toast.appendChild(undo);
    document.querySelector('#toast-region').appendChild(toast);
    window.setTimeout(async () => {
      toast.remove();
      if (!undone) await storage.projects.delete(target.id);
    }, 10000);
  }

  async function setActiveStage(stage) {
    document.querySelectorAll('.stage-tab').forEach((tab) => tab.classList.toggle('active', tab.dataset.stage === stage));
    const stageContent = document.querySelector('#stage-content');
    if (stage === 'create') {
      await renderCreate(stageContent, project);
      return;
    }
    if (stage === 'test') {
      renderTest(stageContent, project);
      return;
    }
    if (stage === 'audit') {
      renderAudit(stageContent, project);
      return;
    }
    if (stage === 'deploy') {
      renderDeploy(stageContent, project);
      return;
    }
    stageContent.innerHTML = `<div class="stage-placeholder"><div class="eyebrow"><span></span> ${stage}</div><h2>${stage[0].toUpperCase() + stage.slice(1)} stage</h2><p>This stage is coming in the next build step.</p></div>`;
  }
}

function renderProjectList(projects, activeId) {
  const list = document.querySelector('#project-list');
  list.innerHTML = '';
  projects.forEach((project) => {
    const link = document.createElement('a');
    link.className = `project-item${project.id === activeId ? ' active' : ''}`;
    link.href = `#/app/project/${encodeURIComponent(project.id)}`;
    const dot = document.createElement('span');
    dot.className = 'project-icon';
    const name = document.createElement('span');
    name.textContent = project.name;
    link.append(dot, name);
    list.appendChild(link);
  });
  const count = document.querySelector('#project-count');
  if (count) count.textContent = projects.length;
}

function openCommandPalette(projects = []) {
  const existing = document.querySelector('#command-palette');
  if (existing) {
    existing.remove();
    return;
  }

  const palette = document.createElement('div');
  palette.id = 'command-palette';
  palette.className = 'command-palette-backdrop';
  palette.innerHTML = '<div class="command-palette" role="dialog" aria-modal="true" aria-label="Command palette"><input id="command-input" type="search" placeholder="Search projects and commands…" aria-label="Search projects and commands" /><div id="command-results" class="command-results"></div></div>';
  document.body.appendChild(palette);

  const input = palette.querySelector('#command-input');
  const results = palette.querySelector('#command-results');

  function renderResults(query) {
    const normalized = query.trim().toLowerCase();
    results.innerHTML = '';
    const commands = [
      { label: 'Go to settings', path: '#/settings' },
      { label: 'Open Create stage', action: 'create' },
      { label: 'Open Test stage', action: 'test' },
      { label: 'Open Audit stage', action: 'audit' },
      { label: 'Open Deploy stage', action: 'deploy' },
      ...projects.map((project) => ({ label: project.name, path: `#/app/project/${encodeURIComponent(project.id)}` }))
    ].filter((item) => item.label.toLowerCase().includes(normalized));

    if (commands.length === 0) {
      results.innerHTML = '<div class="command-empty">No results</div>';
      return;
    }

    commands.forEach((command) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = command.label;
      button.addEventListener('click', () => {
        palette.remove();
        if (command.path) navigate(command.path.slice(1));
        if (command.action) document.querySelector(`.stage-tab[data-stage="${command.action}"]`)?.click();
      });
      results.appendChild(button);
    });
  }

  renderResults('');
  input.addEventListener('input', () => renderResults(input.value));
  input.focus();
  palette.addEventListener('click', (event) => { if (event.target === palette) palette.remove(); });

  storage.get('activity.commandHistory', []).then((history) => {
    const next = [command.label, ...(Array.isArray(history) ? history : [])].filter((label, index, all) => all.indexOf(label) === index).slice(0, 10);
    storage.set('activity.commandHistory', next);
  });
}
