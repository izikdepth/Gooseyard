import { chat } from '../api.js';
import * as storage from '../storage.js';
import * as providers from '../providers.js';

export function renderAudit(container, project) {
  container.innerHTML = `
    <div class="audit-layout">
      <section class="audit-editor-pane">
        <div class="audit-heading"><div><div class="eyebrow"><span></span> Audit</div><h2>Security review</h2></div><button id="run-audit" class="button button-primary" type="button">Run AI audit <span aria-hidden="true">◇</span></button></div>
        <div class="audit-tabs"><button class="editor-tab active" type="button">realm.gno</button><span id="audit-source-status">${project.source ? 'Source loaded' : 'No source'}</span></div>
        <textarea id="audit-source" class="audit-source" spellcheck="false" aria-label="Contract source for audit">${escapeText(project.source || '// Generate or paste contract source in Create first.')}</textarea>
      </section>
      <aside class="audit-findings-pane" aria-label="Audit findings">
        <div class="findings-heading"><span>Findings</span><span id="finding-count" class="finding-count">0</span></div>
        <div class="audit-provider"><label for="audit-provider">Provider</label><select id="audit-provider"><option value="claude">Claude</option><option value="openai">ChatGPT</option><option value="quavence">Quavence</option></select><label for="audit-api-key">API key <span>session only</span></label><input id="audit-api-key" type="password" autocomplete="off" placeholder="Enter API key" /></div>
        <div id="audit-results" class="audit-results empty-state"><div class="empty-icon">◇</div><h3>No audit yet</h3><p>Run a review to identify security concerns.</p></div>
      </aside>
    </div>
  `;

  const runButton = container.querySelector('#run-audit');
  const results = container.querySelector('#audit-results');
  const source = container.querySelector('#audit-source');
  const count = container.querySelector('#finding-count');
  const providerSelect = container.querySelector('#audit-provider');
  const providerKey = container.querySelector('#audit-api-key');

  source.addEventListener('click', () => clearHighlights(source));

  providers.getActive().then(async (activeProvider) => {
    if (!activeProvider) return;
    providerSelect.value = activeProvider.kind;
    providerKey.value = await providers.getKey(activeProvider.id) || '';
  });

  providerSelect.addEventListener('change', async () => {
    const items = await providers.list();
    const matching = items.find((item) => item.kind === providerSelect.value);
    if (!matching) return;
    await providers.setActive(matching.id);
    providerKey.value = await providers.getKey(matching.id) || '';
  });

  async function runAudit() {
    if (!source.value.trim() || source.value.startsWith('// Generate or paste')) {
      renderAuditError(results, 'Contract source is missing. Return to Create and generate source first.');
      return;
    }

    const provider = container.querySelector('#audit-provider').value;
    const apiKey = container.querySelector('#audit-api-key').value;
    if (!apiKey) {
      container.querySelector('#audit-api-key').focus();
      renderAuditError(results, 'Enter an API key for this audit request. The key is not stored.');
      return;
    }

    runButton.disabled = true;
    runButton.textContent = 'Auditing…';
    count.textContent = '—';
    results.className = 'audit-results loading-state';
    results.innerHTML = '<div class="test-skeleton"></div><div class="test-skeleton short"></div><p>Checking source for security findings…</p>';

    const prompt = `Audit the following Gno smart contract source as a security reviewer.
Return ONLY valid JSON in this exact shape:
{"findings":[{"severity":"critical|high|medium|low|info","title":"short title","description":"specific explanation","line":12,"suggested_fix":"recommended fix"}]}
Use line 0 if no line is known. Do not include markdown fences or any text outside the JSON object.

Source:\n${source.value}`;

    try {
      const response = await chat({ provider, api_key: apiKey, prompt });
      const raw = typeof response.message === 'string' ? response.message : '';
      const findings = extractFindings(raw);
      renderFindings(results, findings, source, count);
      project.auditFindings = findings;
      project.updatedAt = Date.now();
      await storage.projects.save(project);
      container.querySelector('#audit-api-key').value = '';
    } catch (error) {
      count.textContent = '0';
      renderAuditError(results, error.message);
    } finally {
      runButton.disabled = false;
      runButton.innerHTML = 'Run AI audit <span aria-hidden="true">◇</span>';
    }
  }

  runButton.addEventListener('click', runAudit);
}

function escapeText(value) {
  const div = document.createElement('div');
  div.textContent = value;
  return div.innerHTML;
}

function extractFindings(raw) {
  let text = raw.trim();
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) text = fenced[1].trim();

  try {
    const parsed = JSON.parse(text);
    if (Array.isArray(parsed.findings)) return parsed.findings;
  } catch (_error) {
    // If the model ignores the JSON instruction, show its output safely as one info finding.
  }

  if (!text) return [];
  return [{ severity: 'info', title: 'AI review summary', description: text, line: 0, suggested_fix: 'Review the summary and verify recommendations manually.' }];
}

function renderFindings(container, findings, source, count) {
  container.className = 'audit-results';
  container.replaceChildren();
  count.textContent = String(findings.length);

  if (!findings.length) {
    container.className = 'audit-results empty-state';
    const heading = document.createElement('h3');
    heading.textContent = 'No findings returned';
    const detail = document.createElement('p');
    detail.textContent = 'The provider returned no structured findings.';
    container.append(heading, detail);
    return;
  }

  findings.forEach((finding, index) => {
    const severity = String(finding.severity || 'info').toLowerCase();
    const allowed = ['critical', 'high', 'medium', 'low', 'info'].includes(severity) ? severity : 'info';
    const line = Number.isInteger(Number(finding.line)) ? Number(finding.line) : 0;

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'finding-card';

    const badge = document.createElement('span');
    badge.className = `finding-severity ${allowed}`;
    badge.textContent = allowed;

    const copy = document.createElement('div');
    const title = document.createElement('strong');
    title.textContent = finding.title || `Finding ${index + 1}`;
    const description = document.createElement('p');
    description.textContent = finding.description || 'No description returned.';
    copy.append(title, description);

    const fix = document.createElement('div');
    fix.className = 'finding-fix';
    fix.textContent = `Suggested fix: ${finding.suggested_fix || 'Review manually.'}`;

    button.append(badge, copy);
    if (line > 0) {
      const location = document.createElement('span');
      location.className = 'finding-line';
      location.textContent = `Line ${line}`;
      button.append(location);
    }
    button.append(fix);

    button.addEventListener('click', () => {
      if (line > 0) highlightLine(source, line);
    });
    container.appendChild(button);
  });
}

function renderAuditError(container, message) {
  container.className = 'audit-results error-state';
  container.replaceChildren();
  const heading = document.createElement('h3');
  heading.textContent = 'Audit unavailable';
  const detail = document.createElement('p');
  detail.textContent = message;
  container.append(heading, detail);
}

function highlightLine(textarea, line) {
  clearHighlights(textarea);
  const lines = textarea.value.split('\n');
  const start = lines.slice(0, Math.max(0, line - 1)).reduce((total, item) => total + item.length + 1, 0);
  const end = start + (lines[line - 1]?.length || 0);
  textarea.focus();
  textarea.setSelectionRange(start, end);
  textarea.scrollTop = Math.max(0, (line - 4) * 21);
  textarea.classList.add('highlight-target');
}

function clearHighlights(textarea) {
  textarea.classList.remove('highlight-target');
}
