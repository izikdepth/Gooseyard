// Public landing page view.
export function renderLanding(app) {
  app.innerHTML = `
    <header class="site-header">
      <a class="brand" href="#/" aria-label="Nubia home"><span class="brand-mark" aria-hidden="true">N</span><span>Nubia</span></a>
      <nav class="site-nav" aria-label="Primary navigation">
        <a href="#features">Features</a><a href="#how-it-works">How it works</a>
        <a class="button button-small button-secondary" href="#/app">Open workspace</a>
      </nav>
    </header>
    <main>
      <section class="hero" aria-labelledby="hero-title">
        <div class="hero-glow" aria-hidden="true"></div>
        <div class="eyebrow"><span></span> AI-native Gno development</div>
        <h1 id="hero-title">Build smart contracts<br /><span>without losing control.</span></h1>
        <p class="hero-copy">Create, test, audit, and deploy Gno contracts from one focused workspace. Nubia keeps your code visible and every action explicit.</p>
        <div class="hero-actions">
          <a class="button button-primary" href="#/app">Start building <span aria-hidden="true">→</span></a>
          <a class="button button-secondary" href="#how-it-works">See how it works</a>
        </div>
        <div class="app-preview" aria-label="Nubia workspace preview">
          <div class="preview-sidebar"><div class="preview-brand"><span class="brand-mark mini">N</span><strong>Nubia</strong></div><span class="preview-label">Projects</span><div class="preview-project active"><span class="project-dot"></span><span>Cosmic Vault</span><span class="project-status"></span></div><div class="preview-project"><span class="project-dot violet"></span><span>Gno Faucet</span></div><div class="preview-project"><span class="project-dot blue"></span><span>Ticket Realm</span></div></div>
          <div class="preview-workspace"><div class="preview-topbar"><div class="preview-tabs"><span>Deploy</span><span>Test</span><span class="active">Audit</span><span>Create</span></div><div class="preview-user">IZ</div></div><div class="preview-content"><div class="code-panel"><div class="code-toolbar"><span>vault.gno</span><span class="saved-dot">Saved</span></div><pre aria-label="Gno code example"><code><b>package</b> vault

<b>import</b> "std"

<b>var</b> owner std.Address

<b>func</b> Init() {\n  owner = std.GetOrigCaller()\n}</code></pre></div><aside class="audit-panel" aria-label="Audit findings preview"><div class="panel-heading"><span>Audit findings</span><span class="finding-count">3</span></div><div class="finding"><span class="severity medium">M</span><div><strong>Reentrancy guard</strong><p>Review external calls in withdrawal flow.</p></div></div><div class="finding"><span class="severity low">L</span><div><strong>Input validation</strong><p>Validate the deposit amount.</p></div></div></aside></div></div>
        </div>
      </section>
      <section class="feature-section" id="features" aria-labelledby="features-title"><div class="section-heading"><div><div class="eyebrow"><span></span> One focused workflow</div><h2 id="features-title">From idea to on-chain.</h2></div><p>Four connected stages. One visible source of truth.</p></div><div class="bento-grid"><article class="feature-card feature-create"><div class="feature-icon">01</div><h3>Create</h3><p>Describe the contract you need. Get editable Gno source without giving up the details.</p></article><article class="feature-card"><div class="feature-icon">02</div><h3>Test</h3><p>Run tests through the backend and inspect pass/fail results with logs.</p></article><article class="feature-card"><div class="feature-icon">03</div><h3>Audit</h3><p>Review findings by severity and jump directly to affected lines.</p></article><article class="feature-card"><div class="feature-icon">04</div><h3>Deploy</h3><p>Choose a network and track deployment status clearly.</p></article></div></section>
      <section class="steps-section" id="how-it-works" aria-labelledby="steps-title"><div class="section-heading"><div><div class="eyebrow"><span></span> Simple by design</div><h2 id="steps-title">How it works</h2></div></div><ol class="steps-list"><li><span>01</span><div><h3>Describe</h3><p>Start with a plain-language brief.</p></div></li><li><span>02</span><div><h3>Review</h3><p>Edit the generated Gno source.</p></div></li><li><span>03</span><div><h3>Verify</h3><p>Test behavior and security findings.</p></div></li><li><span>04</span><div><h3>Ship</h3><p>Deploy with explicit confirmation.</p></div></li></ol></section>
      <section class="cta-section"><div class="cta-glow" aria-hidden="true"></div><div class="eyebrow"><span></span> Your next contract starts here</div><h2>Think it. Build it.<br />Ship it on Gno.</h2><a class="button button-primary" href="#/app">Open workspace <span aria-hidden="true">→</span></a></section>
    </main>
    <footer class="site-footer">
      <p class="footer-credit">
        Brought to you by <span class="footer-highlight">&lt;IZIK/&gt;&deg;</span>
        in collaboration with
        <a class="footer-highlight" href="https://cosmicbull.net" target="_blank" rel="noopener noreferrer">CosmicBull</a>
        and
        <a class="footer-highlight" href="https://quavence.com" target="_blank" rel="noopener noreferrer">Quavence</a>
        &mdash; &copy; 2026
      </p>
      <p class="legal">&copy; 2026 Nubia. All rights reserved.</p>
    </footer>
  `;
}
