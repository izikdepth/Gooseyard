#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$SCRIPT_DIR/.." && pwd)"
HOOKS_DIR="$REPO_ROOT/.git/hooks"

if [ ! -d "$HOOKS_DIR" ]; then
  echo "Skipping git hook install: .git/hooks directory not found."
  exit 0
fi

PRE_PUSH="$HOOKS_DIR/pre-push"
cat > "$PRE_PUSH" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail

if [ "${GOOSEYARD_SKIP_MCP_HOOK:-0}" = "1" ]; then
  exit 0
fi

REPO_ROOT="$(git rev-parse --show-toplevel)"
if [ -x "$REPO_ROOT/scripts/install-mcp.sh" ]; then
  echo "[pre-push] Syncing external gooseyard-mcp installation..."
  bash "$REPO_ROOT/scripts/install-mcp.sh" --yes --update --no-fail-offline
fi
EOF
chmod +x "$PRE_PUSH"
echo "Installed pre-push hook at $PRE_PUSH"
