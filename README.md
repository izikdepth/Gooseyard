<div align="center">

# Nubia

**AI-powered development framework for Gno.land**

Discover → Compose → Build → Test → Verify → Deploy

Built by [Izik](https://github.com/izikdepth) in collaboration with[Cosmic Bull](https://cosmicbull.net) and [Quavence](https://quavence.com)

</div>

---

> **Status: early development.** Nubia is under active construction. This README distinguishes what is [implemented today](#whats-implemented-today) from what is [planned](#planned-capabilities).

## What is Nubia?

Nubia combines a Gno-specialized AI development engine with a visual web workspace to make building on [Gno.land](https://gno.land) faster and more reliable.

Instead of generating everything from scratch, Nubia is designed to discover and reuse existing software from the Cosmic Bull ecosystem first — and build only what is missing.

**Discover what exists. Reuse what works. Build what is missing.**

## Planned Capabilities

### 🤖 AI-Assisted Gno Development

- Generate and modify Gno code — realms (`/r/`), pure packages (`/p/`), and their dependencies
- Debug errors and follow Gno development and security practices

### 🔭 Cosmic Bull Asset Discovery

- Find existing packages, realms, examples, and tools
- Evaluate dependencies, compatibility, and reuse suitability
- Generate new functionality only when nothing suitable exists

### 🖥️ Visual Development Workspace

- Describe applications in natural language
- Preview and refine frontend interfaces
- Inspect generated code, build results, and test reports

### ✅ Testing & Verification

- Run Gno tests and development tooling
- Report what passed, what failed, and what remains unverified
- Never mark work complete without evidence

## What's Implemented Today

The current codebase is an early foundation:

- **Visual workspace** (`frontend/`) — plain HTML/CSS/JS (no build step): project explorer, Monaco editor with AI diff review (Accept/Reject), Test/Audit/Deploy stages, command palette, Adena wallet integration, browser-only storage with export/import
- **Go API** (`api/`, `cmd/`) — contract generation (v2 file operations), fix-with-AI endpoint, build/test proxying to the local `gno` toolchain, unsigned deploy preparation, fee estimates, and read-only chain RPC proxies
- **AI providers** (`claude/`, `openai/`, `llm/`) — Anthropic, OpenAI-compatible, and Quavence endpoints behind one shared tool-calling loop; the browser supplies per-request API keys that are never persisted server-side
- **Read-only Gno MCP** (`src/`) — TypeScript MCP tools guarded by realm/function allowlists
- **Prompt pack** (`prompts/`) — discovery-first workflow, evidence standards, Gno development, security review, and MCP integration

A complete build/test/deploy pipeline (remote `gno` execution, mainnet workflows) and Cosmic Bull asset discovery are still planned.

## How It Will Work

1. **Discover** — find relevant existing software
2. **Evaluate** — inspect dependencies, compatibility, and suitability
3. **Compose** — reuse appropriate assets
4. **Build** — generate the missing application code
5. **Preview** — inspect and refine the interface
6. **Test** — run available checks
7. **Verify** — report actual results and remaining limitations
8. **Deploy** — only with explicit authorization

## Networks

| Network          | Chain ID    | Role                       |
| ---------------- | ----------- | -------------------------- |
| Onyx testnet     | `onyx-1`    | Primary development target |
| Gno.land mainnet | `gnoland-1` | Supported target           |

Local development (`gnodev`) support is planned for a later phase.

## Development

Dependencies and build output are not tracked in git. After a fresh clone:

```sh
npm install && npm install --prefix cosmicbull-mcp
npm run build:mcp   # compiles src/ TypeScript into dist/
npm test            # MCP read-only guard tests + frontend model tests
go test ./...
```

## Run

```sh
go run ./cmd --serve --port=:8080
cd frontend && python3 -m http.server 4173
```

## Roadmap

- [ ] Core development engine
- [ ] React web workspace
- [ ] AI provider integration
- [ ] Cosmic Bull asset discovery and indexing
- [ ] Application interface generation and preview
- [ ] Gno build and test tooling integration
- [ ] Onyx testnet and mainnet workflows
- [ ] Security checks and verification reports
- [ ] End-to-end demo: a complete Gno.land application

**First milestone:** a Gno.land crowdfunding app — built by discovering and reusing real Cosmic Bull assets, generating only the missing pieces, and reporting the assets used, tests run, and remaining limitations.

## Resources

- [Gno.land](https://gno.land) — the chain and ecosystem
- [Gno documentation](https://docs.gno.land)
- [Onyx testnet](https://onyx.testnets.gno.land) · [Faucet](https://faucet.gno.land)
- [Cosmic Bull](https://cosmicbull.net) · [GitHub](https://github.com/SillyZir)

## About Cosmic Bull

Cosmic Bull builds open on-chain software and development tooling for Gno.land. Nubia is intended to become the AI-assisted development layer of that ecosystem.

---

<div align="center">
<sub>Under active development — consult the source code and tests for current functionality.</sub>
</div>

## Contract generation API v2

`POST /api/contracts/generate` returns version 2 file operations. See [`API_GENERATION.md`](API_GENERATION.md) and [`schemas/generate-response.schema.json`](schemas/generate-response.schema.json).

`POST /api/contracts/fix` reuses the same edit-mode pipeline with one supplied file plus an audit finding or test failure.

Legacy `source` and `tests` fields remain available for transition compatibility and are deprecated. The frontend should use `operations`, `warnings`, and `diagnostics`.

Streaming is not available yet.

Provider base URLs are intentionally not accepted to avoid SSRF. A future implementation would require HTTPS-only URLs, an allow-list, private/loopback/link-local blocking, DNS rebinding safeguards, and redirect limits.

Networks accept aliases: `testnet`/`onyx` normalize to `onyx-1`; `mainnet`/`gno-mainnet` normalize to `gnoland-1`. Empty defaults to `onyx-1`.
