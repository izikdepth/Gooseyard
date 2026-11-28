# Contract generation API v2

`POST /api/contracts/generate` and `POST /contracts/generate` return file operations for generated Gno projects.

Streaming is not available yet. `/generate/stream` is not implemented.

## Request

```json
{
  "network": "onyx",
  "name": "vault",
  "package_path": "gno.land/r/demo/vault",
  "prompt": "Create a Gno vault realm",
  "requirements": "",
  "provider": "claude",
  "api_key": "${API_KEY}",
  "model": "",
  "mode": "create",
  "context": {
    "files": [{ "path": "vault/vault.gno", "content": "package vault" }],
    "selection": { "path": "vault/vault.gno", "startLine": 1, "endLine": 5, "text": "package vault" },
    "findings": [{ "id": "finding-1", "severity": "high", "path": "vault/vault.gno", "startLine": 1, "endLine": 5, "message": "Review authorization" }]
  }
}
```

`mode` defaults to `create`. `context` is optional and all context must be explicitly supplied by the client. The server does not discover or send unrequested files.

Network aliases: `testnet` and `onyx` normalize to `onyx-1`; `mainnet` and `gno-mainnet` normalize to `gnoland-1`; an empty network defaults to `onyx-1`. Any other value is rejected.

When `package_path` is omitted it is derived from `name`; the name is slugified into a valid package identifier (lowercase, non-alphanumerics to `_`, e.g. `Cosmic Vault` becomes `gno.land/r/demo/cosmic_vault`) — Gno package clauses cannot contain dashes. The required package clause is the final path component with `-` replaced by `_`; the generation prompts and server diagnostics enforce this. An explicit `package_path` must match `gno.land/(r|p)/<namespace>/<name>` with lowercase segments.

## Fix endpoint

`POST /api/contracts/fix` reuses the edit-mode pipeline for a single supplied file:

```json
{
  "network": "onyx-1",
  "path": "vault/vault.gno",
  "source": "package vault\n...",
  "finding": { "id": "f1", "severity": "high", "path": "vault/vault.gno", "startLine": 2, "endLine": 2, "message": "Review authorization" },
  "test_failure": "vault_test.gno:3: unexpected render",
  "provider": "claude",
  "api_key": "${API_KEY}",
  "model": "",
  "package_path": ""
}
```

Either `finding` or `test_failure` (or both) should be present. The response is the same v2 shape as generation and the update operation targets the supplied path. Rate limits and size limits are shared with generation.

## Response

The machine-readable schema is `schemas/generate-response.schema.json`.

```json
{
  "version": 2,
  "status": "generated",
  "network": "onyx",
  "name": "vault",
  "package_path": "gno.land/r/demo/vault",
  "prompt": "Create a Gno vault realm",
  "message": "Contract source was generated with Cosmic Bull reuse guidance and Gno test expectations.",
  "summary": "Created a vault realm, test, module and README.",
  "analysis": "{\"understanding\":\"...\",\"package_name\":\"vault\",...}",
  "operations": [
    { "op": "create", "path": "vault/vault.gno", "content": "package vault", "reason": "Main vault realm" }
  ],
  "warnings": [],
  "diagnostics": [],
  "test": { "status": "passed", "command": "gno test .", "output": "ok  .  4.9s" },
  "source": "package vault",
  "tests": ""
}
```

`analysis` is the planning-phase output: before generating, the backend consults the read-only Gno MCP (function lists of allowlisted realms), combines it with the Nubia workflow prompts, and asks the model to analyze the request and produce an explicit build plan. The plan then drives code generation. Disable with `"discover": false` in the request or `NUBIA_DISCOVERY_PHASE=0` server-wide.

`test` carries the automatic `gno test` run over the generated files (`"auto_test": false` or `NUBIA_AUTO_TEST=0` to skip). Status is `passed`, `failed`, or `unavailable` (toolchain not installed). Transient provider failures (DePIN SLA timeouts, offline models, gateway 500/502/503/504) are retried automatically; failures pass the provider's message through to the client.

`source` and `tests` are deprecated transition fields. Existing clients may continue to use them for one transition release. `source` contains the primary non-test `.gno` operation content; `tests` contains the primary `_test.gno` content.

## Limits

- 100 generated files per response
- 256 KB per file
- 2 MB generated content total
- 6 directory levels
- 120 characters per path name
- 100 context files
- 256 KB per context file
- 2 MB context content total
- 480-second provider deadline by default (two-phase planning + generation)

Environment overrides:

- `NUBIA_GENERATE_MAX_FILES`
- `NUBIA_GENERATE_MAX_FILE_BYTES`
- `NUBIA_GENERATE_MAX_TOTAL_BYTES`
- `NUBIA_GENERATE_MAX_DEPTH`
- `NUBIA_GENERATE_MAX_NAME_LENGTH`
- `NUBIA_CONTEXT_MAX_FILES`
- `NUBIA_CONTEXT_MAX_FILE_BYTES`
- `NUBIA_CONTEXT_MAX_TOTAL_BYTES`
- `NUBIA_GENERATE_TIMEOUT_SECONDS`
- `NUBIA_GENERATE_RATE_LIMIT`
- `NUBIA_GENERATE_RATE_WINDOW_SECONDS`
- `NUBIA_HTTP_WRITE_TIMEOUT_SECONDS` (HTTP server write timeout; default 600)
- `NUBIA_PROVIDER_ATTEMPTS` (retry attempts for transient provider failures; default 3)
- `NUBIA_PROVIDER_HTTP_TIMEOUT_SECONDS` (per-call provider HTTP timeout; default 180)
- `NUBIA_DISCOVERY_PHASE` (`0` disables the MCP-informed planning phase; default on)
- `NUBIA_AUTO_TEST` (`0` disables the automatic gno test run; default on)
- `NUBIA_DISCOVERY_REALMS` (comma-separated realms the planning phase reads via MCP)
- `NUBIA_QUAVENCE_BASE_URL` / `NUBIA_OPENAI_BASE_URL` / `NUBIA_ANTHROPIC_BASE_URL` (operator overrides for provider endpoints; staging/testing only)
- `TRUST_PROXY` (`1` to trust `X-Forwarded-For` for rate limiting; off by default)

Allowed response file types: `.gno`, `_test.gno`, `_filetest.gno`, `gnomod.toml`, `.md`, `.toml`, `.json`, `.txt`. `gnowork.toml` and other file types are rejected.

For create mode, the primary package layout is:

```text
vault/vault.gno
vault/vault_test.gno
vault/gnomod.toml
vault/README.md
```

Filetests belong under `vault/filetests/` and use `_filetest.gno`.

The server replaces model-supplied `gnomod.toml` with:

```toml
module = "gno.land/r/demo/vault"
gno = "0.9"
```

## Errors

All generation failures use:

```json
{ "error": { "code": "provider_error", "message": "The provider could not complete this request." } }
```

Codes:

- `invalid_request`
- `missing_api_key`
- `provider_error`
- `provider_rate_limited`
- `rate_limited`
- `timeout`
- `response_unparseable`

No provider stack trace or API key is returned.

## Curled examples

Create:

```bash
curl -sS http://localhost:8080/api/contracts/generate \
  -H 'Content-Type: application/json' \
  -d '{"network":"onyx","name":"vault","package_path":"gno.land/r/demo/vault","prompt":"Create a simple Gno vault realm","provider":"claude","api_key":"${ANTHROPIC_API_KEY}"}'
```

Expected shape: `version=2`, `operations` containing `vault/vault.gno`, `vault/vault_test.gno`, `vault/gnomod.toml`, and `vault/README.md`, plus legacy `source` and `tests`.

Edit with context:

```bash
curl -sS http://localhost:8080/api/contracts/generate \
  -H 'Content-Type: application/json' \
  -d '{"network":"onyx","name":"vault","package_path":"gno.land/r/demo/vault","prompt":"Add a withdraw function","provider":"claude","api_key":"${ANTHROPIC_API_KEY}","mode":"edit","context":{"files":[{"path":"vault/vault.gno","content":"package vault"}]}}'
```

Expected shape: v2 response. Edit operations may only update supplied paths or create new paths.

Bad validation request:

```bash
curl -sS http://localhost:8080/api/contracts/generate \
  -H 'Content-Type: application/json' \
  -d '{"network":"onyx","name":"vault","package_path":"gno.land/r/demo/vault","prompt":"Create files","provider":"claude","api_key":"${ANTHROPIC_API_KEY}","mode":"invalid"}'
```

Expected:

```json
{ "error": { "code": "invalid_request", "message": "mode must be create or edit" } }
```

## Manual generated-file test

Generate a realm, copy the returned operations to files, then send only the package files to the existing test endpoint:

```bash
mkdir -p vault
cat > vault/vault.gno <<'EOF'
package vault

func Render(path string) string { return "" }
EOF

cat > vault/vault_test.gno <<'EOF'
package vault

import "testing"

func TestRender(t *testing.T) {
	if Render("") != "" { t.Fatalf("unexpected render") }
}
EOF

curl -sS http://localhost:8080/api/gno/test \
  -H 'Content-Type: application/json' \
  -d '{"name":"vault","files":[{"name":"vault.gno","body":"package vault\n\nfunc Render(path string) string { return \"\" }"},{"name":"vault_test.gno","body":"package vault\n\nimport \"testing\"\n\nfunc TestRender(t *testing.T) { if Render(\"\") != \"\" { t.Fatalf(\"unexpected render\") } }"}]}'
```

Check layout, package name and `gnomod.toml` if the generated project fails.

## Follow-ups

- Add provider `base_url` only after SSRF safeguards: HTTPS only, allow-list, private/loopback/link-local block, DNS rebinding protection and redirect limits.
- Package selection for Test/Audit/Deploy remains a frontend/backend integration follow-up.
- Structured audit endpoint, per-test/per-file parsing, fix/patch endpoint and formatter endpoint remain separate tasks.
- Nested `_filetest.gno` discovery remains a separate follow-up.
