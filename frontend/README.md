# Nubia frontend

Nubia is a plain HTML, CSS, and JavaScript workspace for creating, testing, auditing, and deploying Gno smart contracts.

## Run locally

From the Nubia repository root:

```sh
python3 -m http.server 4173
```

Open:

- Landing page: `http://localhost:4173/frontend/#/`
- Workspace: `http://localhost:4173/frontend/#/app`
- Settings: `http://localhost:4173/frontend/#/settings`

Start the Go backend in another terminal:

```sh
cd /home/izik/Nubia
go run ./cmd --serve --port=:8080
```

The frontend expects the backend at `http://localhost:8080` by default. Change it at `#/settings` (Backend section) — the value is saved locally and applied after reload. A `?backend=<url>` query parameter overrides it for one session on localhost only. Note the content security policy in `frontend/index.html` allow-lists specific backend hosts; add your backend origin there if you point Nubia elsewhere.

## Verify the stages

1. Open `#/app` and confirm projects, sidebar, stage tabs, Ctrl/Cmd+K palette, Ctrl/Cmd+P quick file search, and backend connection state work.
2. Open **Create**, enter a contract description (Ctrl/Cmd+K or the Generate button), choose a provider, and generate source. Generated files land in the explorer with an AI badge; edits to modified files open an Accept/Reject diff review.
3. Edit the source and open **Test**. Run tests or a build-only check and verify pass/fail status and log output. Tab badges show pass/fail counts and a "stale" marker when the code changed after the run.
4. Open **Audit**, run the AI audit, click findings to select the returned line, dismiss/restore them, and use Fix with AI to review a proposed patch before applying it.
5. Open **Deploy**, review testnet defaults, connect Adena, prepare the package, and review the rough fee. Pre-flight checks warn when tests failed or critical findings are open. Adena signs and broadcasts with DoContract; the frontend polls the backend RPC proxy until confirmation. Mainnet requires explicit confirmation.

## Security and limitations

- API keys are session-only by default (kept in `sessionStorage`); the optional passphrase mode encrypts them with WebCrypto (AES-GCM, PBKDF2 250k). Only the explicit "stored" choice in the provider editor writes a key to `localStorage`.
- Project names and source are stored only in browser `localStorage`/IndexedDB. Backups can include keys only when you tick "Include API keys".
- AI output is inserted through text nodes and is not rendered as raw HTML.
- Signing and broadcasting happen in Adena through DoContract. The backend never receives private keys or signs transactions.
- `/deploy/prepare` builds the unsigned `/vm.m_addpkg` message. `/fees/estimate` returns a labeled rough or simulated estimate.
- `/chain/status`, `/chain/tx/:hash`, and `/chain/balance/:address` are allow-listed read-only RPC proxies.
- Mainnet support remains guarded by the existing explicit confirmation.

## Deploying the frontend

Nubia is static. Deploy the `frontend/` directory to any static host and ensure:

- The backend URL is reachable from the hosted frontend.
- The backend `ALLOWED_ORIGINS` environment variable includes the frontend origin.
- HTTPS is used for production hosting.

Example:

```sh
ALLOWED_ORIGINS="https://your-site.example" go run ./cmd --serve --port=:8080
```
