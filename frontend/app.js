import { getRoute, routePattern } from './js/router.js';
import { renderLanding } from './js/views/landing.js?v=20261207-v17';
import { acquireTabGuard, isMobileDevice, MAX_ACTIVE_WORKSPACE_TABS } from './js/tab-guard.js?v=20261207-v35';
import { showToast } from './js/ui/toast.js?v=20261209-v43';
import * as persistence from './js/storage.js';

const app = document.querySelector('#app');

await persistence.initialize();

let activeWorkspaceGuard = null;

function renderTabLimitGuard(target, guard, onContinue) {
  target.innerHTML = `<main class="empty-page tab-guard-page"><h1>Too many active Gooseyard tabs</h1><p>This browser already has ${MAX_ACTIVE_WORKSPACE_TABS} active Gooseyard workspace tabs open. To keep the app and sandbox responsive, extra tabs pause automatically.</p><div class="tab-guard-actions"><button type="button" id="tab-guard-takeover" class="button button-primary">Open workspace in this tab</button><a class="button button-secondary" href="#/">Return home</a></div></main>`;
  target.querySelector('#tab-guard-takeover')?.addEventListener('click', () => {
    guard.forceTakeOver();
    onContinue();
  });
}

function renderMobileUnavailable(target) {
  target.innerHTML = `<main class="empty-page mobile-guard-page" role="alert"><span class="empty-icon" aria-hidden="true">⚠</span><h1>Not available on mobile</h1><div class="tab-guard-actions"><a class="button button-primary" href="#/">Return home</a></div></main>`;
}

window.addEventListener('gooseyard:mainnet-warning', (event) => {
  const existing = document.querySelector('#mainnet-warning-popup');
  existing?.remove();
  if (event.detail === false) return;
  showToast({
    id: 'mainnet-warning-popup',
    className: 'toast mainnet-warning-toast',
    role: 'status',
    message: typeof event.detail === 'string' && event.detail
      ? event.detail
      : 'You are on Mainnet. Transactions use real funds.',
    dismissLabel: 'Dismiss mainnet warning',
    durationMs: 5000,
  });
});

window.addEventListener('gooseyard:storage-warning', (event) => {
  showToast({
    className: 'toast storage-warning',
    message: event.detail,
    linkHref: '#/settings',
    linkLabel: 'Manage data',
    durationMs: 8000,
    onLinkClick: (clickEvent) => {
      const pattern = routePattern(getRoute());
      if (pattern === 'app' || pattern === 'project') {
        clickEvent.preventDefault();
        window.dispatchEvent(new CustomEvent('gooseyard:open-settings', { detail: { section: 'data' } }));
      }
    },
  });
});

async function renderRoute() {
  const route = getRoute();
  const pattern = routePattern(route);

  if (pattern === 'landing') {
    activeWorkspaceGuard?.release();
    activeWorkspaceGuard = null;
    document.title = 'Gooseyard — Build Gno smart contracts with AI';
    renderLanding(app);
  } else if ((pattern === 'app' || pattern === 'project' || pattern === 'settings') && isMobileDevice()) {
    activeWorkspaceGuard?.release();
    activeWorkspaceGuard = null;
    document.title = 'Gooseyard — Not available on mobile';
    renderMobileUnavailable(app);
  } else if (pattern === 'app' || pattern === 'project') {
    if (!activeWorkspaceGuard) {
      activeWorkspaceGuard = acquireTabGuard();
    }
    const openWorkspace = () => {
      const target =
        pattern === 'app'
          ? import('./js/views/workspace.js?v=20261209-v43').then(({ renderWorkspace }) => renderWorkspace(app))
          : import('./js/views/workspace.js?v=20261209-v43').then(({ renderWorkspace }) => {
              const projectId = decodeURIComponent(route.split('/').pop());
              return renderWorkspace(app, projectId);
            });
      target.catch((err) => {
        console.error('Failed to load workspace view:', err);
        app.innerHTML = '<main class="empty-page" role="alert"><h1>Unable to load workspace</h1><p>Please reload the page or check the browser console for details.</p><a class="button button-primary" href="#/">Return home</a></main>';
      });
    };
    if (!activeWorkspaceGuard.allowed) {
      renderTabLimitGuard(app, activeWorkspaceGuard, () => {
        activeWorkspaceGuard.allowed = true;
        openWorkspace();
      });
    } else {
      openWorkspace();
    }
  } else if (pattern === 'settings') {
    activeWorkspaceGuard?.release();
    activeWorkspaceGuard = null;
    document.title = 'Settings — Gooseyard';
    await import('./js/views/settings.js?v=20261209-v43').then(({ renderSettings }) => renderSettings(app));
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
if (typeof window.matchMedia === 'function') {
  const mobileMedia = window.matchMedia('(max-width: 768px)');
  mobileMedia.addEventListener?.('change', () => {
    const pattern = routePattern(getRoute());
    if (pattern === 'app' || pattern === 'project' || pattern === 'settings') {
      renderRoute();
    }
  });
}
window.addEventListener('gooseyard:toast', (event) => {
  showToast({ message: event.detail, durationMs: 2600 });
});

const mockWalletRequested = new URLSearchParams(window.location.search).get('mockwallet') === '1';
if (mockWalletRequested) {
  await import('./js/dev/mock-adena.js');
}

renderRoute();
