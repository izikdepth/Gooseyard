import { getRoute, routePattern } from './js/router.js';
import { renderLanding } from './js/views/landing.js?v=20261125-landing-final';
import * as persistence from './js/storage.js';

const app = document.querySelector('#app');

await persistence.initialize();

window.addEventListener('nubia:storage-warning', (event) => {
  const toastRegion = document.querySelector('#toast-region');
  if (!toastRegion) return;
  const toast = document.createElement('div');
  toast.className = 'toast storage-warning';
  toast.textContent = event.detail;
  const manageLink = document.createElement('a');
  manageLink.href = '#/settings';
  manageLink.textContent = ' Manage data';
  toast.appendChild(manageLink);
  toastRegion.appendChild(toast);
  window.setTimeout(() => toast.remove(), 8000);
});

async function renderRoute() {
  const route = getRoute();
  const pattern = routePattern(route);

  if (pattern === 'landing') {
    document.title = 'Nubia — Build Gno smart contracts with AI';
    renderLanding(app);
  } else if (pattern === 'app') {
    import('./js/views/workspace.js?v=20261130-generate').then(({ renderWorkspace }) => renderWorkspace(app));
  } else if (pattern === 'project') {
    const projectId = decodeURIComponent(route.split('/').pop());
    import('./js/views/workspace.js?v=20261130-generate').then(({ renderWorkspace }) => renderWorkspace(app, projectId));
  } else if (pattern === 'settings') {
    document.title = 'Settings — Nubia';
    await import('./js/views/settings.js?v=20261130-nobackend').then(({ renderSettings }) => renderSettings(app));
  } else {
    app.innerHTML = '<main class="empty-page"><h1>Page not found</h1><p>The route does not exist.</p><a class="button button-primary" href="#/">Return home</a></main>';
  }

  const anchor = route === 'features' || route === '/features'
    ? 'features'
    : route === 'how-it-works' || route === '/how-it-works'
      ? 'how-it-works'
      : null;
  if (anchor) {
    requestAnimationFrame(() => {
      document.getElementById(anchor)?.scrollIntoView({ behavior: 'instant', block: 'start' });
    });
  } else {
    window.scrollTo({ top: 0, behavior: 'instant' });
  }
}

window.addEventListener('hashchange', renderRoute);
window.addEventListener('nubia:toast', (event) => {
  const toastRegion = document.querySelector('#toast-region');
  const toast = document.createElement('div');
  toast.className = 'toast';
  toast.textContent = event.detail;
  toastRegion.appendChild(toast);
  window.setTimeout(() => toast.remove(), 2600);
});

const mockWalletRequested = new URLSearchParams(window.location.search).get('mockwallet') === '1';
if (mockWalletRequested) {
  await import('./js/dev/mock-adena.js');
}

renderRoute();
