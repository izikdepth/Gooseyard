// Hash router: it reads location.hash and renders the matching view.
export function getRoute() {
  const hash = window.location.hash || '#/';
  return hash.startsWith('#') ? hash.slice(1) : hash;
}

export function navigate(path) {
  window.location.hash = path;
}

export function onRouteChange(callback) {
  window.addEventListener('hashchange', callback);
}

export function routePattern(route) {
  if (route === '/' || route === '/features' || route === '/how-it-works') return 'landing';
  if (route === 'features' || route === 'how-it-works') return 'landing';
  if (route === '/app') return 'app';
  if (route === '/settings') return 'settings';
  if (route.startsWith('/app/project/')) return 'project';
  return 'not-found';
}
