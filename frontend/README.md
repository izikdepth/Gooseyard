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

The frontend expects the backend at `http://localhost:8080` by default. Change it at `#/settings` or in `frontend/js/api.js`.

## Verify the stages

1. Open `#/app` and confirm projects, sidebar, stage tabs, Ctrl/Cmd+K palette, and backend connection state work.
2. Open **Create**, enter a contract description, expand provider settings, enter a session-only API key, and generate source.
3. Edit the source and open **Test**. Run tests and verify pass/fail status and log output.
4. Open **Audit**, enter a session-only API key, run the AI audit, and click findings to select the returned line.
5. Open **Deploy**, review testnet defaults, connect Adena, prepare the package, and review the rough fee. Adena signs and broadcasts with DoContract; the frontend polls the backend RPC proxy until confirmation. Mainnet requires confirmation.

## Security and limitations

- API keys are not stored; they are sent only with their current AI request.
- Project names and source are stored only in browser `localStorage`.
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
