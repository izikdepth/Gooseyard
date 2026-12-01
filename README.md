<div align="center">

# NUBIA

**Build Gno smart contracts with AI.** Nubia is a web platform where you can create, test, review, and deploy contracts using your own AI API key.

**Describe → Build → Test → Audit → Deploy**

Built in collaboration with [Cosmic Bull](https://cosmicbull.net) and [Quavence](https://quavence.com).

</div>

---

## What is Nubia?

Nubia is a web platform for creating, testing, reviewing, and deploying [Gno](https://gno.land) smart contracts using your own AI API key.

To give the AI Gno-specific context, Nubia uses [gno-mcp](https://github.com/gnoverse/gno-mcp) to access Gno guidance and inspect on-chain code. It also uses [Cosmic Bull](https://cosmicbull.net)'s catalogue to find reusable Gno packages and example applications.

## How It Works

### 1. Describe

Tell the AI what you want to build. You can start with a prompt or use the provided samples to test the platform. Nubia expands the prompt into detailed build instructions and begins the build.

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
npm install --prefix cosmicbull-mcp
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

## Roadmap

Track progress in the [roadmap](./ROADMAP.md).

## Resources

- [Gno.land](https://gno.land) — the chain and ecosystem
- [Gno documentation](https://docs.gno.land)
- [Onyx testnet](https://onyx.testnets.gno.land) · [Faucet](https://faucet.gno.land)
- [Cosmic Bull](https://cosmicbull.net) · [GitHub](https://github.com/SillyZir)

---

<div align="center">
<sub>Under active development — consult the source code and tests for current functionality.</sub>
</div>
