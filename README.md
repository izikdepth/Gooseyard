<div align="center">

# GOOSEYARD

**Build Gno smart contracts with AI.** Gooseyard is a web IDE for creating, testing, reviewing ("auditing") gno smart contracts using just an AI provider api key and deploying your contract to the mainnet or testnet.

**Describe → Build → Test → Audit → Deploy**

Built in collaboration with [Quavence](https://quavence.com).

</div>

---

## What is Gooseyard?

Gooseyard is a web IDE for creating, testing, reviewing, and deploying [Gno](https://gno.land) smart contracts using your own AI API key.

To give the AI Gno-specific context, Gooseyard integrates the external [gooseyard-mcp](https://github.com/izikdepth/gooseyard-mcp) server powered by the [gooseyard-indexer](https://github.com/izikdepth/gooseyard-indexer) and Gooseyard's curated Cosmic Bull catalog.

## How It Works

### 1. Describe

Tell the AI what you want to build. You can start with a prompt or use the provided samples to test the platform. Gooseyard expands the prompt into detailed build instructions and begins the build.

### 2. Build

The AI writes the smart contract source files.

### 3. Test

Ask the AI to write tests for the smart contract, or import an existing contract to test. The tests run in an isolated sandbox.

### 4. AI Review

Ask the AI to review the contract for potential issues.

### 5. Deploy

Review the target network and estimated cost, then confirm deployment.

## Networks

| Network          | Chain ID    | Role                       |
| ---------------- | ----------- | -------------------------- |
| Onyx testnet     | `onyx-1`    | Primary development target |
| Gno.land mainnet | `gnoland-1` | Supported target           |

## Development

Dependencies and build output are not tracked in Git. After a fresh clone:

```sh
npm install
bash scripts/install-mcp.sh --yes
npm test
go test ./...
```

Gooseyard installs `izikdepth/gooseyard-mcp` externally into `.gooseyard-mcp/` (auto-synced via `scripts/install-mcp.sh`, git pre-push hooks, CI, and the `Dockerfile`) instead of vendoring MCP source inside the Go repository. Set `GNO_INDEXER_URL` (default `http://127.0.0.1:1111`), `GNO_INDEXER_BIN`, or `GNO_INDEXER_DB` if connecting to a live `gooseyard-indexer` instance.

For a detailed verification checklist, see the [frontend development guide](./frontend/README.md).

## Run Locally

Start the Go backend:

```sh
go run ./cmd --serve --port=:8080
```

In a second terminal, start the frontend from the repository root:

```sh
python3 -m http.server 4173
```

Open [http://localhost:4173/frontend/#/app](http://localhost:4173/frontend/#/app).

### Cgroup v2 sandbox setup

The sandbox requires a systemd-delegated cgroup v2 subtree. It reads the process cgroup from `/proc/self/cgroup` and never creates/run cgroups at `/sys/fs/cgroup` itself or in a shared terminal/session cgroup.

For development, run Gooseyard in a dedicated systemd scope or service. The process can run as an ordinary user; it must not use `sudo` or execute as root. For example:

```sh
mkdir -p ~/.config/systemd/user
cp deploy/gooseyard.service ~/.config/systemd/user/gooseyard.service
# Edit ExecStart and WorkingDirectory for your checkout.
systemctl --user daemon-reload
systemctl --user enable --now gooseyard.service
```

The service must contain:

```ini
[Service]
Delegate=yes
Environment=GOOSEYARD_CGROUP_ROOT=.
```

For a system-wide production service, install `deploy/gooseyard.service`, create the `gooseyard` user, and configure `ExecStart` and `WorkingDirectory`, then:

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now gooseyard.service
```

No `sudo` is needed while Gooseyard is running. If delegation, the `memory` controller, or the `pids` controller is unavailable, startup fails clearly instead of falling back to an unbounded sandbox. The server moves itself into a child `supervisor` cgroup, enables those controllers on the delegated parent, and creates a sibling cgroup for every run.

## Deploy on Railway

Gooseyard ships with a v2-ready root [`Dockerfile`](./Dockerfile), [`railway.toml`](./railway.toml), and [`.dockerignore`](./.dockerignore) so Railway builds `./cmd`, compiles upstream `gno`, installs external `gooseyard-mcp`, bundles Node.js + static assets from `frontend/`, and serves both the UI and API from a single service on `$PORT` with health checks at `/api/health`.

1. Connect the repository to a Railway service (leave **Root Directory** blank at the repo root so Railway uses `railway.toml` and `Dockerfile`).
2. Generate a public domain in Railway Networking settings (`*.up.railway.app`) — same-origin API requests work automatically with zero `ALLOWED_ORIGINS` or frontend URL configuration.
3. Configure recommended Railway environment variables as needed:
   - `GNO_INDEXER_URL=http://<indexer-service>.railway.internal:1111` (connects `gooseyard-mcp` over Railway private networking to your `gooseyard-indexer` service for Mainnet package context, `gno_indexer_audit`, and `gno_indexer_verify`).
   - `GOOSEYARD_MCP_TOKEN` or `GITHUB_TOKEN` (build-time variable, only needed if `izikdepth/gooseyard-mcp` is private).
   - `GOOSEYARD_AUTO_SWITCH=1`, `GOOSEYARD_AUTO_REPAIR=1`, `GOOSEYARD_AUTO_TEST=1` (enabled by default in the `Dockerfile`).
   - Inside unprivileged Railway containers where `bwrap` user namespaces or cgroup v2 delegation are unavailable, `gno/sandbox.go` automatically falls back to `rlimit` isolation so `gno build` and `gno test` still run cleanly.

### Optional: Separate Frontend Service on Railway

If you host `frontend/` as its own static Railway service instead of using the single container above:

- Set `ALLOWED_ORIGINS=https://<your-frontend-domain>.up.railway.app` on the Go backend service.
- Point the frontend at your backend service via `<meta name="gooseyard-backend" content="https://<your-backend>.up.railway.app" />` in `frontend/index.html`, the **Settings** view, or `?backend=https://<your-backend>.up.railway.app`.

## Roadmap

Track progress in the [roadmap](./ROADMAP.md).

## Resources

- [Gno.land](https://gno.land) — the chain and ecosystem
- [Gno documentation](https://docs.gno.land)
- [Onyx testnet](https://onyx.testnets.gno.land) · [Faucet](https://faucet.gno.land)

---

<div align="center">
<sub>Under active development — open pr or submit issues.</sub>
</div>
