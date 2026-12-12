#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$SCRIPT_DIR/.." && pwd)"

REPO="${GOOSEYARD_MCP_REPO:-izikdepth/gooseyard-mcp}"
BRANCH="${GOOSEYARD_MCP_BRANCH:-Master}"
VERSION="${GOOSEYARD_MCP_VERSION:-latest}"
INSTALL_DIR="${GOOSEYARD_MCP_DIR:-$REPO_ROOT/.gooseyard-mcp}"
LOCAL_SRC="${GOOSEYARD_MCP_LOCAL_DIR:-}"
MCP_CONFIG_TARGET="${GOOSEYARD_MCP_CONFIG:-$REPO_ROOT/.mcp.json}"
AUTH_TOKEN="${GOOSEYARD_MCP_TOKEN:-${GITHUB_TOKEN:-${GH_TOKEN:-}}}"

ENSURE_ONLY=0
FORCE_UPDATE=0
SKIP_SETUP=0
NO_FAIL_OFFLINE=0
SETUP_ARGS=("--yes" "--skip-smoke")

usage() {
  cat <<'EOF'
Gooseyard External MCP Installer

Downloads and configures https://github.com/izikdepth/gooseyard-mcp into .gooseyard-mcp
and writes project MCP configuration (.mcp.json).

Usage:
  scripts/install-mcp.sh [options]

Options:
  --ensure            Install/setup only if dist/src/index.js or .mcp.json is missing
  --update, --force   Always re-download the latest release/branch archive
  --dir PATH          Install directory (default: <repo>/.gooseyard-mcp)
  --local-dir PATH    Install from a local directory instead of downloading from GitHub
  --repo OWNER/REPO   GitHub repo (default: izikdepth/gooseyard-mcp)
  --branch BRANCH     Fallback branch if no release exists (default: Master)
  --version TAG       Release tag to install (default: latest)
  --network NET       Default chain ID (gnoland-1 or onyx-1) passed to setup.mjs
  --indexer-url URL   Indexer REST base URL passed to setup.mjs
  --skip-setup        Skip running scripts/setup.mjs (.mcp.json configuration)
  --no-fail-offline   Warn and keep existing install if offline/unauthenticated download fails
  -y, --yes           Accepted for non-interactive callers
  -h, --help          Show this help
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --ensure)
      ENSURE_ONLY=1
      shift
      ;;
    --update|--force)
      FORCE_UPDATE=1
      shift
      ;;
    --dir)
      INSTALL_DIR="$2"
      shift 2
      ;;
    --local-dir)
      LOCAL_SRC="$2"
      shift 2
      ;;
    --repo)
      REPO="$2"
      shift 2
      ;;
    --branch)
      BRANCH="$2"
      shift 2
      ;;
    --version)
      VERSION="$2"
      shift 2
      ;;
    --network)
      SETUP_ARGS+=("--network" "$2")
      shift 2
      ;;
    --indexer-url)
      SETUP_ARGS+=("--indexer-url" "$2")
      shift 2
      ;;
    --skip-setup)
      SKIP_SETUP=1
      shift
      ;;
    --no-fail-offline)
      NO_FAIL_OFFLINE=1
      shift
      ;;
    -y|--yes|--non-interactive)
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

require_cmd() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "Error: required command '$1' not found." >&2
    exit 1
  fi
}

require_cmd node
require_cmd npm

NODE_MAJOR="$(node -p "Number(process.versions.node.split('.')[0])")"
if [ "$NODE_MAJOR" -lt 20 ]; then
  echo "Error: Node.js >= 20 is required for gooseyard-mcp (found $(node -v))." >&2
  exit 1
fi

ENTRYPOINT="$INSTALL_DIR/dist/src/index.js"

run_setup() {
  if [ "$SKIP_SETUP" -eq 1 ]; then
    return 0
  fi
  if [ -f "$INSTALL_DIR/scripts/setup.mjs" ]; then
    echo "Configuring MCP client config ($MCP_CONFIG_TARGET)..."
    node "$INSTALL_DIR/scripts/setup.mjs" "${SETUP_ARGS[@]}" --target "$MCP_CONFIG_TARGET"
  fi
}

if [ "$ENSURE_ONLY" -eq 1 ] && [ "$FORCE_UPDATE" -eq 0 ] && [ -f "$ENTRYPOINT" ]; then
  if [ "$SKIP_SETUP" -eq 0 ] && [ ! -f "$MCP_CONFIG_TARGET" ]; then
    run_setup
  fi
  echo "gooseyard-mcp already installed at $ENTRYPOINT"
  exit 0
fi

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT
STAGE_DIR="$TMP_DIR/stage"
mkdir -p "$STAGE_DIR"

export GIT_TERMINAL_PROMPT=0

if [ -n "$LOCAL_SRC" ]; then
  if [ ! -d "$LOCAL_SRC" ] || [ ! -f "$LOCAL_SRC/package.json" ]; then
    echo "Error: local MCP source directory invalid: $LOCAL_SRC" >&2
    exit 1
  fi
  echo "Copying gooseyard-mcp from local directory $LOCAL_SRC..."
  if [ -d "$LOCAL_SRC/node_modules/@modelcontextprotocol/sdk" ] && [ -f "$LOCAL_SRC/dist/src/index.js" ]; then
    tar -C "$LOCAL_SRC" --exclude='.git' --exclude='release' -cf - . | tar -C "$STAGE_DIR" -xf -
  else
    tar -C "$LOCAL_SRC" --exclude='node_modules' --exclude='.git' --exclude='release' -cf - . | tar -C "$STAGE_DIR" -xf -
  fi
else
  require_cmd tar
  DOWNLOADED=0
  ARCHIVE="$TMP_DIR/gooseyard-mcp.tar.gz"
  CURL_AUTH_ARGS=()
  if [ -n "$AUTH_TOKEN" ]; then
    CURL_AUTH_ARGS=(-H "Authorization: Bearer $AUTH_TOKEN")
  fi

  # 1. Try GitHub Release API (with optional Bearer token for private repos)
  if command -v curl >/dev/null 2>&1; then
    API_URL="https://api.github.com/repos/$REPO/releases"
    if [ "$VERSION" = "latest" ]; then
      RELEASE_URL="$API_URL/latest"
    else
      RELEASE_URL="$API_URL/tags/$VERSION"
    fi

    echo "Checking GitHub release for $REPO ($VERSION)..."
    RELEASE_JSON=""
    if RELEASE_JSON="$(curl -fsSL "${CURL_AUTH_ARGS[@]}" -H "Accept: application/vnd.github+json" "$RELEASE_URL" 2>/dev/null)"; then
      read -r ASSET_API_URL ASSET_BROWSER_URL SHA_API_URL SHA_BROWSER_URL < <(
        RELEASE_JSON="$RELEASE_JSON" node -e '
          const data = JSON.parse(process.env.RELEASE_JSON || "{}");
          const assets = Array.isArray(data.assets) ? data.assets : [];
          const tgz = assets.find((a) => /^gooseyard-mcp-.*\.tar\.gz$/.test(a.name));
          const sha = tgz ? assets.find((a) => a.name === `${tgz.name}.sha256`) : null;
          console.log(`${tgz?.url || ""} ${tgz?.browser_download_url || ""} ${sha?.url || ""} ${sha?.browser_download_url || ""}`);
        '
      )
      DOWNLOAD_ASSET=""
      if [ -n "$AUTH_TOKEN" ] && [ -n "${ASSET_API_URL:-}" ]; then
        if curl -fsSL "${CURL_AUTH_ARGS[@]}" -H "Accept: application/octet-stream" "$ASSET_API_URL" -o "$ARCHIVE"; then
          DOWNLOAD_ASSET="$ASSET_API_URL"
        fi
      elif [ -n "${ASSET_BROWSER_URL:-}" ]; then
        if curl -fsSL "$ASSET_BROWSER_URL" -o "$ARCHIVE"; then
          DOWNLOAD_ASSET="$ASSET_BROWSER_URL"
        fi
      fi
      if [ -n "$DOWNLOAD_ASSET" ]; then
        echo "Downloaded release asset."
        if [ -n "${SHA_API_URL:-}" ] || [ -n "${SHA_BROWSER_URL:-}" ]; then
          SHA_OK=0
          if [ -n "$AUTH_TOKEN" ] && [ -n "${SHA_API_URL:-}" ]; then
            curl -fsSL "${CURL_AUTH_ARGS[@]}" -H "Accept: application/octet-stream" "$SHA_API_URL" -o "$ARCHIVE.sha256" && SHA_OK=1 || true
          elif [ -n "${SHA_BROWSER_URL:-}" ]; then
            curl -fsSL "$SHA_BROWSER_URL" -o "$ARCHIVE.sha256" && SHA_OK=1 || true
          fi
          if [ "$SHA_OK" -eq 1 ]; then
            EXPECTED_HASH="$(awk '{print $1}' "$ARCHIVE.sha256")"
            ACTUAL_HASH="$(node -e '
              const fs = require("fs");
              const crypto = require("crypto");
              console.log(crypto.createHash("sha256").update(fs.readFileSync(process.argv[1])).digest("hex"));
            ' "$ARCHIVE")"
            if [ "$EXPECTED_HASH" != "$ACTUAL_HASH" ]; then
              echo "Error: SHA-256 checksum mismatch for gooseyard-mcp archive." >&2
              exit 1
            fi
            echo "Verified SHA-256 checksum."
          fi
        fi
        DOWNLOADED=1
      fi
    fi

    # 2. Try GitHub tarball endpoint (works for both public repos and private repos with Bearer token)
    if [ "$DOWNLOADED" -eq 0 ]; then
      TARBALL_URLS=()
      if [ "$VERSION" = "latest" ]; then
        TARBALL_URLS+=("https://api.github.com/repos/$REPO/tarball/$BRANCH" "https://api.github.com/repos/$REPO/tarball")
      else
        TARBALL_URLS+=("https://api.github.com/repos/$REPO/tarball/$VERSION")
      fi
      for TARBALL_URL in "${TARBALL_URLS[@]}"; do
        echo "Fetching GitHub archive for $REPO ($TARBALL_URL)..."
        if curl -fsSL "${CURL_AUTH_ARGS[@]}" -H "Accept: application/vnd.github+json" "$TARBALL_URL" -o "$ARCHIVE" 2>/dev/null; then
          DOWNLOADED=1
          break
        fi
      done
    fi
  fi

  # 3. Try non-interactive git clone via SSH first (git@github.com:...), then HTTPS
  if [ "$DOWNLOADED" -eq 0 ] && command -v git >/dev/null 2>&1; then
    SSH_URL="git@github.com:$REPO.git"
    HTTPS_URL="https://github.com/$REPO.git"
    if [ -n "$AUTH_TOKEN" ]; then
      HTTPS_URL="https://x-access-token:${AUTH_TOKEN}@github.com/$REPO.git"
    fi

    echo "Cloning $SSH_URL ($BRANCH)..."
    if GIT_SSH_COMMAND="ssh -o BatchMode=yes -o ConnectTimeout=8" git clone --depth 1 --branch "$BRANCH" "$SSH_URL" "$TMP_DIR/cloned" 2>/dev/null || \
       GIT_SSH_COMMAND="ssh -o BatchMode=yes -o ConnectTimeout=8" git clone --depth 1 "$SSH_URL" "$TMP_DIR/cloned" 2>/dev/null; then
      tar -C "$TMP_DIR/cloned" --exclude='.git' -cf - . | tar -C "$STAGE_DIR" -xf -
      DOWNLOADED=2
    else
      echo "Attempting non-interactive HTTPS clone from github.com/$REPO..."
      if git clone --depth 1 --branch "$BRANCH" "$HTTPS_URL" "$TMP_DIR/cloned" 2>/dev/null || \
         git clone --depth 1 "$HTTPS_URL" "$TMP_DIR/cloned" 2>/dev/null; then
        tar -C "$TMP_DIR/cloned" --exclude='.git' -cf - . | tar -C "$STAGE_DIR" -xf -
        DOWNLOADED=2
      fi
    fi
  fi

  if [ "$DOWNLOADED" -eq 0 ]; then
    msg="Failed to download $REPO ($VERSION / $BRANCH) from GitHub. Ensure SSH access (git@github.com:$REPO.git) or set GOOSEYARD_MCP_TOKEN / GITHUB_TOKEN."
    if [ "$NO_FAIL_OFFLINE" -eq 1 ] && [ -f "$ENTRYPOINT" ]; then
      echo "Warning: $msg Keeping existing installation at $INSTALL_DIR." >&2
      run_setup
      exit 0
    fi
    echo "Error: $msg" >&2
    exit 1
  elif [ "$DOWNLOADED" -eq 1 ]; then
    EXTRACT_DIR="$TMP_DIR/extracted"
    mkdir -p "$EXTRACT_DIR"
    tar -xzf "$ARCHIVE" -C "$EXTRACT_DIR"
    EXTRACTED_ROOT="$(find "$EXTRACT_DIR" -mindepth 1 -maxdepth 1 -type d | head -n 1)"
    if [ -z "$EXTRACTED_ROOT" ]; then
      echo "Error: downloaded archive was empty." >&2
      exit 1
    fi
    tar -C "$EXTRACTED_ROOT" -cf - . | tar -C "$STAGE_DIR" -xf -
  fi
fi

cd "$STAGE_DIR"
PREBUILT_DIST=0
if [ -f "$STAGE_DIR/dist/src/index.js" ]; then
  PREBUILT_DIST=1
fi

if [ ! -d "$STAGE_DIR/node_modules/@modelcontextprotocol/sdk" ]; then
  echo "Installing gooseyard-mcp Node dependencies..."
  if [ -f "$STAGE_DIR/package-lock.json" ]; then
    if [ "$PREBUILT_DIST" -eq 1 ]; then
      npm ci --omit=dev --no-audit --no-fund
    else
      npm ci --no-audit --no-fund
    fi
  else
    if [ "$PREBUILT_DIST" -eq 1 ]; then
      npm install --omit=dev --no-audit --no-fund
    else
      npm install --no-audit --no-fund
    fi
  fi
fi

if [ ! -f "$STAGE_DIR/dist/src/index.js" ]; then
  echo "Building gooseyard-mcp TypeScript sources..."
  npm run build
  npm prune --omit=dev
fi

if [ ! -f "$STAGE_DIR/dist/src/index.js" ]; then
  echo "Error: dist/src/index.js missing after build." >&2
  exit 1
fi

mkdir -p "$(dirname "$INSTALL_DIR")"
BACKUP_DIR=""
if [ -e "$INSTALL_DIR" ]; then
  BACKUP_DIR="$TMP_DIR/old_install"
  mv "$INSTALL_DIR" "$BACKUP_DIR"
fi
if ! mv "$STAGE_DIR" "$INSTALL_DIR"; then
  if [ -n "$BACKUP_DIR" ] && [ -e "$BACKUP_DIR" ]; then
    mv "$BACKUP_DIR" "$INSTALL_DIR"
  fi
  echo "Error: failed to move staged MCP installation into $INSTALL_DIR." >&2
  exit 1
fi
rm -rf "$BACKUP_DIR"

cd "$INSTALL_DIR"
run_setup
echo "Installed and configured gooseyard-mcp at $INSTALL_DIR"
