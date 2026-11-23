// The app starts here. This first stage is intentionally limited to the public landing page.
// Later stages add the hash router and workspace views without changing the static-server setup.

const app = document.querySelector('#app');

function landingPage() {
  app.innerHTML = `
    <header class="site-header">
      <a class="brand" href="#/" aria-label="Nubai home">
        <span class="brand-mark" aria-hidden="true">N</span>
        <span>Nubai</span>
      </a>
      <nav class="site-nav" aria-label="Primary navigation">
        <a href="#features">Features</a>
        <a href="#how-it-works">How it works</a>
        <a class="button button-small button-secondary" href="#/app">Open workspace</a>
      </nav>
    </header>

    <main>
      <section class="hero" aria-labelledby="hero-title">
        <div class="hero-glow" aria-hidden="true"></div>
        <div class="eyebrow"><span></span> AI-native Gno development</div>
        <h1 id="hero-title">Build smart contracts<br /><span>without losing control.</span></h1>
        <p class="hero-copy">Create, test, audit, and deploy Gno contracts from one focused workspace. Nubai keeps your code visible and every action explicit.</p>
        <div class="hero-actions">
          <a class="button button-primary" href="#/app">Start building <span aria-hidden="true">→</span></a>
          <a class="button button-secondary" href="#how-it-works">See how it works</a>
        </div>

        <div class="app-preview" aria-label="Nubai workspace preview">
          <div class="preview-sidebar">
            <div class="preview-brand"><span class="brand-mark mini">N</span><strong>Nubai</strong></div>
            <span class="preview-label">Projects</span>
            <div class="preview-project active"><span class="project-dot"></span><span>Cosmic Vault</span><span class="project-status"></span></div>
            <div class="preview-project"><span class="project-dot violet"></span><span>Gno Faucet</span></div>
            <div class="preview-project"><span class="project-dot blue"></span><span>Ticket Realm</span></div>
          </div>

          <div class="preview-workspace">
            <div class="preview-topbar">
              <div class="preview-tabs">
                <span>Deploy</span><span>Test</span><span class="active">Audit</span><span>Create</span>
              </div>
              <div class="preview-user">IZ</div>
            </div>
            <div class="preview-content">
              <div class="code-panel">
                <div class="code-toolbar"><span>vault.gno</span><span class="saved-dot">Saved</span></div>
                <pre aria-label="Gno code example"><code><b>package</b> vault

<b>import</b> "std"

<b>var</b> owner std.Address

<b>func</b> Init() {
  owner = std.GetOrigCaller()
}

<b>func</b> Deposit() {
  std.AssertNotStaking()
  // transfer handled by chain
}</code></pre>
              </div>
              <aside class="audit-panel" aria-label="Audit findings preview">
                <div class="panel-heading"><span>Audit findings</span><span class="finding-count">3</span></div>
                <div class="finding"><span class="severity medium">M</span><div><strong>Reentrancy guard</strong><p>Review external calls in withdrawal flow.</p></div></div>
                <div class="finding"><span class="severity low">L</span><div><strong>Input validation</strong><p>Validate the deposit amount.</p></div></div>
                <div class="finding"><span class="severity info">I</span><div><strong>Package naming</strong><p>Follow Gno naming conventions.</p></div></div>
              </aside>
            </div>
          </div>
        </div>
      </section>

      <section class="feature-section" id="features" aria-labelledby="features-title">
        <div class="section-heading">
          <div>
            <div class="eyebrow"><span></span> One focused workflow</div>
            <h2 id="features-title">From idea to on-chain.</h2>
          </div>
          <p>Four connected stages. One visible source of truth.</p>
        </div>

        <div class="bento-grid">
          <article class="feature-card feature-create">
            <div class="feature-icon" aria-hidden="true">01</div>
            <h3>Create</h3>
            <p>Describe the contract you need. Get editable Gno source without giving up the details.</p>
            <div class="prompt-preview"><span class="prompt-avatar">N</span><span>Create a token vault with depositor tracking.</span></div>
          </article>
          <article class="feature-card">
            <div class="feature-icon" aria-hidden="true">02</div>
            <h3>Test</h3>
            <p>Run tests through the backend and inspect pass/fail results with the logs that explain them.</p>
            <div class="test-preview"><span class="test-pass">✓ TestDeposit</span><span class="test-pass">✓ TestWithdraw</span><span class="test-run">○ TestPermissions</span></div>
          </article>
          <article class="feature-card">
            <div class="feature-icon" aria-hidden="true">03</div>
            <h3>Audit</h3>
            <p>Review AI findings by severity and jump directly to the affected lines in the editor.</p>
            <div class="severity-preview"><span>Critical</span><span>High</span><span>Medium</span><span>Low</span></div>
          </article>
          <article class="feature-card">
            <div class="feature-icon" aria-hidden="true">04</div>
            <h3>Deploy</h3>
            <p>Choose a network, confirm your package path, and track deployment status clearly.</p>
            <div class="deploy-preview"><span class="network-dot"></span><strong>Onyx testnet</strong><span>Selected</span></div>
          </article>
        </div>
      </section>

      <section class="steps-section" id="how-it-works" aria-labelledby="steps-title">
        <div class="section-heading">
          <div>
            <div class="eyebrow"><span></span> Simple by design</div>
            <h2 id="steps-title">How it works</h2>
          </div>
        </div>
        <ol class="steps-list">
          <li><span>01</span><div><h3>Describe</h3><p>Start from a plain-language contract brief.</p></div></li>
          <li><span>02</span><div><h3>Review</h3><p>Edit and understand the generated Gno source.</p></div></li>
          <li><span>03</span><div><h3>Verify</h3><p>Test behavior and inspect AI security findings.</p></div></li>
          <li><span>04</span><div><h3>Ship</h3><p>Deploy to testnet or confirm mainnet explicitly.</p></div></li>
        </ol>
      </section>

      <section class="cta-section">
        <div class="cta-glow" aria-hidden="true"></div>
        <div class="eyebrow"><span></span> Your next contract starts here</div>
        <h2>Think it. Build it.<br />Ship it on Gno.</h2>
        <a class="button button-primary" href="#/app">Open workspace <span aria-hidden="true">→</span></a>
      </section>
    </main>

    <footer class="site-footer">
      <a class="brand footer-brand" href="#/" aria-label="Nubai home"><span class="brand-mark" aria-hidden="true">N</span><span>Nubai</span></a>
      <p>Brought to you by izik in collaboration with cosmicbull.net and quavence.com — 2026</p>
    </footer>
  `;
}

landingPage();
