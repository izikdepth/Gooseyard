import { getMetrics } from '../api.js';
import { renderBrandLogo } from '../tab-guard.js?v=20261205-v11';

function formatStat(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  return value.toLocaleString();
}

export function renderLanding(app) {
  app.innerHTML = `
    <div class="landing-page">
      <header class="site-header" id="site-header">
        <a class="brand" href="#/" aria-label="Gooseyard home">
          <span class="brand-mark" aria-hidden="true">${renderBrandLogo({ priority: true })}</span><span>Gooseyard</span>
        </a>
        <button class="mobile-menu-button" type="button" aria-label="Open navigation menu" aria-controls="mobile-menu" aria-expanded="false">
          <span></span><span></span>
        </button>
        <nav class="site-nav" aria-label="Primary navigation">
          <a href="#features" data-nav-section="features">Features</a>
          <a href="#how-it-works" data-nav-section="how-it-works">How it works</a>
          <a class="button button-small button-secondary" href="#/app">Open workspace</a>
        </nav>
        <nav class="mobile-menu" id="mobile-menu" aria-label="Mobile navigation" hidden>
          <a href="#features" data-nav-section="features">Features</a>
          <a href="#how-it-works" data-nav-section="how-it-works">How it works</a>
          <a class="button button-primary" href="#/app">Open workspace</a>
        </nav>
      </header>

      <main>
        <section class="hero" aria-labelledby="hero-title">
          <div class="hero-glow" aria-hidden="true"></div>
          <div class="eyebrow"><span></span> AI-native Gno development</div>
          <h1 id="hero-title">Build smart contracts<br><span>without losing control.</span></h1>
          <p class="hero-copy">Create, test, "audit", and deploy Gno smart contracts in one focused workspace. Gno is the smart contract language of gno.land.</p>
          <div class="hero-actions">
            <a class="button button-primary" href="#/app"><span>Start building</span><span class="button-arrow" aria-hidden="true">→</span></a>
            <a class="button button-secondary" href="#how-it-works">See how it works</a>
          </div>
          <p class="hero-wallet-note">Non-custodial: your keys stay in your browser cache. Testnet by default.</p>

          <figure class="app-preview" aria-hidden="true">
            <div class="preview-sidebar">
              <div class="preview-brand"><span class="brand-mark mini" aria-hidden="true">${renderBrandLogo({ mini: true })}</span><strong>Gooseyard</strong></div>
              <span class="preview-label">Projects</span>
              <div class="preview-project active"><span class="project-dot"></span><span>Goose</span></div>
              <div class="preview-project"><span class="project-dot"></span><span>Gno Faucet</span></div>
              <div class="preview-project"><span class="project-dot"></span><span>Ticket Realm</span></div>
            </div>
            <div class="preview-workspace">
              <div class="preview-topbar">
                <div class="preview-tabs"><span>Code</span><span>Test</span><span class="active">Audit</span><span>Deploy</span></div>
                <div class="preview-user">IZ</div>
              </div>
              <div class="preview-content">
                <div class="code-panel">
                  <div class="code-toolbar"><span>realm.gno</span><span class="saved-dot">Saved</span></div>
                  <pre role="region" aria-label="Sample Gno contract preview" tabindex="0"><code><span><b>package</b> vault</span>
<span><b>import</b> (</span>
<span>  <b>"chain/runtime"</b></span>
<span>  <b>"chain/runtime/unsafe"</b></span>
<span>)</span>

<span><b>var</b> balances = <b>map[address]</b>uint64{}</span>
<span></span>
<span class="code-line-muted">08  <b>func</b> Deposit(cur realm, amount uint64) {</span>
<span class="code-highlight">09    caller := unsafe.OriginCaller()</span>
<span>10    balances[caller] += amount</span>
<span>11  }</span>
<span></span>
<span class="code-highlight">13  <b>func</b> Withdraw(cur realm, amount uint64) {</span>
<span>14    runtime.AssertOriginCall()</span>
<span class="code-highlight">15    caller := unsafe.OriginCaller()</span>
<span>16    <b>if</b> balances[caller] &lt; amount { <b>return</b> }</span>
<span>17    balances[caller] -= amount</span>
<span>18  }</span></code></pre>
                </div>
                <aside class="audit-panel">
                  <div class="panel-heading"><span>Audit findings</span><span class="finding-count">2</span></div>
                  <div class="finding"><span class="severity medium">Medium</span><div><strong>Withdraw lacks transfer check</strong><p>Line 15 should verify the caller balance.</p></div></div>
                  <div class="finding"><span class="severity low">Low</span><div><strong>Amount validation</strong><p>Line 13 should reject zero or excess amounts.</p></div></div>
                </aside>
              </div>
            </div>
            <figcaption class="mockup-caption">Vault contract preview · 2 Audit findings</figcaption>
          </figure>
        </section>

        <section class="metrics-section" id="metrics" aria-labelledby="metrics-title">
          <div class="metrics-header">
            <div><div class="eyebrow"><span></span> Live ecosystem activity</div><h2 id="metrics-title">Built and shipped on Gooseyard</h2></div>
            <p class="metrics-status" id="metrics-updated">Connecting to telemetry…</p>
          </div>
          <div class="metrics-grid" role="list">
            <article class="metric-card" role="listitem">
              <span class="metric-label">Contracts deployed</span>
              <strong class="metric-value" id="metric-deployed">—</strong>
              <span class="metric-sub" id="metric-deployed-split">onyx-1 · gnoland-1</span>
            </article>
            <article class="metric-card" role="listitem">
              <span class="metric-label">Daily active users</span>
              <strong class="metric-value" id="metric-dau">—</strong>
              <span class="metric-sub">Active today (UTC)</span>
            </article>
            <article class="metric-card" role="listitem">
              <span class="metric-label">Weekly active users</span>
              <strong class="metric-value" id="metric-wau">—</strong>
              <span class="metric-sub">Trailing 7 days</span>
            </article>
            <article class="metric-card" role="listitem">
              <span class="metric-label">Total builders</span>
              <strong class="metric-value" id="metric-total-users">—</strong>
              <span class="metric-sub" id="metric-generated-sub">All-time unique users</span>
            </article>
          </div>
        </section>

        <section class="workflow-section" id="how-it-works" aria-labelledby="workflow-title">
          <div class="section-heading">
            <div><div class="eyebrow"><span></span> Continuous workflow</div><h2 id="workflow-title">How it works</h2></div>
            <p>One loop from first draft to a reviewed contract. Deploy becomes available after tests and audit pass.</p>
          </div>
          <div class="workflow-loop">
            <div class="workflow-flow">
              <article class="workflow-node">
                <div class="workflow-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 20h9M16.5 3.5a2.12 2.12 0 013 3L8 18l-4 1 1-4z"/></svg></div>
                <h3>Create</h3><p>Describe or edit Gno source.</p>
              </article>
              <span class="workflow-arrow" aria-hidden="true">→</span>
              <article class="workflow-node">
                <div class="workflow-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M9 11l3 3L22 4M21 12v7a2 2 0 01-2 2H5a2 2 0 01-2-2V5a2 2 0 012-2h11"/></svg></div>
                <h3>Test</h3><p>Run tests and inspect logs.</p>
              </article>
              <span class="workflow-arrow" aria-hidden="true">→</span>
              <article class="workflow-node">
                <div class="workflow-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10zM9 12l2 2 4-4"/></svg></div>
                <h3>Audit</h3><p>Review findings by line.</p>
              </article>
              <span class="workflow-arrow" aria-hidden="true">→</span>
              <article class="workflow-node">
                <div class="workflow-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M14.7 6.3a4 4 0 010 5.4l-5 5a4 4 0 01-5.4-5.4l1.4-1.4M9.3 17.7a4 4 0 010-5.4l5-5a4 4 0 015.4 5.4l-1.4 1.4"/></svg></div>
                <h3>Fix</h3><p>Fix with AI or edit manually.</p>
              </article>
              <span class="workflow-arrow workflow-exit" aria-hidden="true">→</span>
              <article class="workflow-node workflow-deploy">
                <div class="workflow-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M22 2L11 13M22 2l-7 20-4-9-9-4z"/></svg></div>
                <h3>Deploy</h3><p>Use Adena after checks pass.</p>
              </article>
            </div>
            <svg class="workflow-loop-back" viewBox="0 0 1120 90" aria-hidden="true" preserveAspectRatio="none"><path d="M812 70 C600 88 320 88 275 50"/><path d="M275 50 l10 2 -4 9"/></svg>
          </div>
        </section>

        <section class="feature-section" id="features" aria-labelledby="features-title">
          <div class="section-heading"><div><div class="eyebrow"><span></span> The workspace</div><h2 id="features-title">Features</h2></div><p>Focused tools for a single Gno development loop.</p></div>
          <div class="bento-grid">
            <article class="feature-card"><div class="feature-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 20h9M16.5 3.5a2.12 2.12 0 013 3L8 18l-4 1 1-4z"/></svg></div><h3>AI generation</h3><p>Describe a contract and generate editable Gno source.</p><div class="feature-example">“A vault for GNOT deposits”</div></article>
            <article class="feature-card"><div class="feature-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M9 11l3 3L22 4M21 12v7a2 2 0 01-2 2H5a2 2 0 01-2-2V5a2 2 0 012-2h11"/></svg></div><h3>Test results</h3><p>Run tests and inspect pass/fail status and logs.</p><div class="feature-example">Pass/fail plus command output</div></article>
            <article class="feature-card"><div class="feature-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10zM9 12l2 2 4-4"/></svg></div><h3>Click-to-line audit</h3><p>Review findings and jump to their source line.</p><div class="feature-example">Severity and line anchor</div></article>
            <article class="feature-card"><div class="feature-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M14.7 6.3a4 4 0 010 5.4l-5 5a4 4 0 01-5.4-5.4l1.4-1.4M9.3 17.7a4 4 0 010-5.4l5-5a4 4 0 015.4 5.4l-1.4 1.4"/></svg></div><h3>Fix with AI</h3><p>Send a finding back for a proposed source fix.</p><div class="feature-example">Review before applying</div></article>
            <article class="feature-card"><div class="feature-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M22 2L11 13M22 2l-7 20-4-9-9-4z"/></svg></div><h3>Wallet-signed deploy</h3><p>Prepare and deploy through the Adena wallet.</p><div class="feature-example">Testnet first; Mainnet uses real funds</div></article>
            <article class="feature-card"><div class="feature-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M4 7h16M4 12h16M4 17h16"/></svg></div><h3>Browser-only storage</h3><p>Projects and settings stay in browser storage. No account is required.</p><div class="feature-example">Local projects and backups</div></article>
          </div>
        </section>

        <section class="trust-section" aria-labelledby="trust-title">
          <div><div class="eyebrow"><span></span> Trust and safety</div><h2 id="trust-title">Clear controls, explicit actions.</h2></div>
          <p>Your keys stay in your browser cache. Mainnet switching requires explicit confirmation each time and uses real funds. AI tests and "audits" assist review, but do not replace a professional audit.</p>
        </section>

        <section class="cta-section" aria-labelledby="cta-title">
          <div class="cta-glow" aria-hidden="true"></div>
          <div class="eyebrow"><span></span> Your next contract starts here</div>
          <h2 id="cta-title">Think it. Build it.<br><span>Ship it on Gno.</span></h2>
          <a class="button button-primary" href="#/app"><span>Open workspace</span><span class="button-arrow" aria-hidden="true">→</span></a>
        </section>
      </main>

      <footer class="site-footer" aria-label="Footer">
        <div class="footer-top">
          <div class="footer-brand-col">
            <a class="brand" href="#/" aria-label="Gooseyard home">
              <span class="brand-mark" aria-hidden="true">${renderBrandLogo()}</span><span>Gooseyard</span>
            </a>
            <p class="footer-tagline">AI-native workspace for building, testing, auditing, and deploying Gno smart contracts.</p>
            <div class="footer-community">
              <a class="community-pill" href="https://t.me/gooseyard_app" target="_blank" rel="noopener noreferrer">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21.5 4.2L2.9 11.4c-1.3.5-1.3 1.2-.2 1.6l4.7 1.5 11-6.9c.5-.3 1-.1.6.2l-8.9 8-.3 4.8c.5 0 .7-.2 1-.5l2.3-2.2 4.8 3.5c.9.5 1.5.2 1.7-.8l3.1-14.7c.3-1.3-.5-1.9-1.2-1.7z"/></svg>
                <span>Join Telegram community</span>
                <span class="link-arrow" aria-hidden="true">↗</span>
              </a>
            </div>
          </div>

          <div class="footer-links-col">
            <span class="footer-col-label">Partner</span>
            <a class="partner-card" href="https://quavence.com" target="_blank" rel="noopener noreferrer">
              <picture class="partner-logo-wrap">
                <source srcset="assets/quavence-partner-64.webp" type="image/webp" />
                <img class="partner-logo-img" src="assets/quavence_partner.jpg" alt="" width="32" height="32" loading="lazy" decoding="async" />
              </picture>
              <span class="partner-meta">
                <strong>Quavence</strong>
                <small>quavence.com</small>
              </span>
              <span class="link-arrow" aria-hidden="true">↗</span>
            </a>
          </div>

          <nav class="footer-nav-col" aria-label="Footer links">
            <span class="footer-col-label">Links</span>
            <ul class="footer-links" role="list">
              <li><a href="#features">Features</a></li>
              <li><a href="#how-it-works">How it works</a></li>
              <li><a href="#/app">Open workspace</a></li>
              <li><a href="https://t.me/gooseyard_app" target="_blank" rel="noopener noreferrer">Community (Telegram)</a></li>
            </ul>
          </nav>
        </div>

        <div class="footer-bottom">
          <p class="footer-credit">© 2026 Gooseyard</p>
        </div>
      </footer>
    </div>
  `;

  const header = app.querySelector('#site-header');
  const menuButton = app.querySelector('.mobile-menu-button');
  const mobileMenu = app.querySelector('#mobile-menu');

  function setMenu(open) {
    menuButton.setAttribute('aria-expanded', String(open));
    menuButton.setAttribute('aria-label', open ? 'Close navigation menu' : 'Open navigation menu');
    mobileMenu.hidden = !open;
  }

  menuButton.addEventListener('click', () => {
    const open = menuButton.getAttribute('aria-expanded') !== 'true';
    setMenu(open);
    if (open) mobileMenu.querySelector('a')?.focus();
  });
  document.addEventListener('pointerdown', (event) => {
    if (!mobileMenu.hidden && !mobileMenu.contains(event.target) && !menuButton.contains(event.target)) setMenu(false);
  });
  mobileMenu.addEventListener('click', (event) => { if (event.target.closest('a')) setMenu(false); });
  mobileMenu.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') { setMenu(false); menuButton.focus(); }
    if (event.key === 'Tab') {
      const items = [...mobileMenu.querySelectorAll('a, button')].filter((item) => !item.hidden);
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
  });

  function syncHeader() { header.classList.toggle('scrolled', window.scrollY > 8); }
  window.addEventListener('scroll', syncHeader, { passive: true });
  syncHeader();

  const sections = [...app.querySelectorAll('#features, #how-it-works')];
  const navLinks = [...app.querySelectorAll('[data-nav-section]')];
  function syncActiveLink() {
    let active = '';
    const offset = window.scrollY + 160;
    sections.forEach((section) => { if (section.offsetTop <= offset) active = section.id; });
    navLinks.forEach((link) => link.classList.toggle('active', link.dataset.navSection === active));
  }
  window.addEventListener('scroll', syncActiveLink, { passive: true });
  syncActiveLink();

  app.querySelectorAll('a[href^="#"]').forEach((link) => {
    link.addEventListener('click', (event) => {
      const targetId = link.getAttribute('href')?.slice(1);
      if (!targetId || targetId === '/') return;
      const target = app.querySelector(`#${CSS.escape(targetId)}`);
      if (!target) return;
      event.preventDefault();
      target.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
    });
  });

  async function refreshLandingMetrics() {
    if (document.visibilityState === 'hidden') return;
    try {
      const data = await getMetrics();
      if (!app.querySelector('#metric-deployed')) return;
      app.querySelector('#metric-deployed').textContent = formatStat(data.contracts_deployed);
      app.querySelector('#metric-dau').textContent = formatStat(data.daily_active_users);
      app.querySelector('#metric-wau').textContent = formatStat(data.weekly_active_users);
      app.querySelector('#metric-total-users').textContent = formatStat(data.total_users);
      const onyx = data.contracts_deployed_by_network?.['onyx-1'] ?? 0;
      const mainnet = data.contracts_deployed_by_network?.['gnoland-1'] ?? 0;
      app.querySelector('#metric-deployed-split').textContent = `${formatStat(onyx)} onyx-1 · ${formatStat(mainnet)} gnoland-1`;
      app.querySelector('#metric-generated-sub').textContent = `${formatStat(data.contracts_generated ?? 0)} contracts generated`;
      app.querySelector('#metrics-updated').textContent = 'Live API telemetry';
    } catch {
      const statusEl = app.querySelector('#metrics-updated');
      if (statusEl) statusEl.textContent = 'Offline — start backend for live metrics';
    }
  }
  refreshLandingMetrics();
}
