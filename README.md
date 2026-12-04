<div align="center">

# GNOOSEYARD 

**Build Gno smart contracts with AI.** Gnooseyard is a web platform where you can create, test, review, and deploy contracts using your own AI API key.

**Describe → Build → Test → Audit → Deploy**

Built in collaboration with [Quavence](https://quavence.com).

</div>

---

## What is Gnooseyard?

Gnooseyard is a web platform for creating, testing, reviewing, and deploying [Gno](https://gno.land) smart contracts using your own AI API key.

To give the AI Gno-specific context, Gnooseyard uses [gno-mcp](https://github.com/gnoverse/gno-mcp) to access Gno guidance and inspect on-chain code. It also uses Gnooseyar's catalogue to find reusable Gno packages and example applications.

## How It Works

### 1. Describe

Tell the AI what you want to build. You can start with a prompt or use the provided samples to test the platform. Gnooseyard expands the prompt into detailed build instructions and begins the build.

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
npm install --prefix gnooseyard-mcp
npm run build:mcp
npm test
go test ./...
```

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

For development, run Gnooseyard in a dedicated systemd scope or service. The process can run as an ordinary user; it must not use `sudo` or execute as root. For example:

```sh
mkdir -p ~/.config/systemd/user
cp deploy/gnooseyard.service ~/.config/systemd/user/gnooseyard.service
# Edit ExecStart and WorkingDirectory for your checkout.
systemctl --user daemon-reload
systemctl --user enable --now gnooseyard.service
```

The service must contain:

```ini
[Service]
Delegate=yes
Environment=NUBIA_CGROUP_ROOT=.
```

For a system-wide production service, install `deploy/gnooseyard.service`, create the `gnooseyard` user, and configure `ExecStart` and `WorkingDirectory`, then:

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now gnooseyard.service
```

No `sudo` is needed while Gnooseyard is running. If delegation, the `memory` controller, or the `pids` controller is unavailable, startup fails clearly instead of falling back to an unbounded sandbox. The server moves itself into a child `supervisor` cgroup, enables those controllers on the delegated parent, and creates a sibling cgroup for every run.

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
