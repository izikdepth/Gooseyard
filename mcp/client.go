package mcp

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	sdkmcp "github.com/modelcontextprotocol/go-sdk/mcp"
)

// Client owns a stdio connection to the external Gooseyard Gno MCP server.
type Client struct {
	session *sdkmcp.ClientSession
}

// ResolveRepoRoot walks up from cwd (then the executable directory) to locate the Gooseyard repo root.
func ResolveRepoRoot() string {
	var starts []string
	if cwd, err := os.Getwd(); err == nil && cwd != "" {
		starts = append(starts, cwd)
	}
	if exe, err := os.Executable(); err == nil && exe != "" {
		starts = append(starts, filepath.Dir(exe))
	}
	for _, start := range starts {
		for dir := start; ; dir = filepath.Dir(dir) {
			if hasRepoMarker(dir) {
				return dir
			}
			parent := filepath.Dir(dir)
			if parent == dir {
				break
			}
		}
	}
	return ""
}

func hasRepoMarker(dir string) bool {
	if _, err := os.Stat(filepath.Join(dir, "go.mod")); err == nil {
		return true
	}
	if _, err := os.Stat(filepath.Join(dir, "scripts", "install-mcp.sh")); err == nil {
		return true
	}
	return false
}

func fileExists(path string) bool {
	if path == "" {
		return false
	}
	info, err := os.Stat(path)
	return err == nil && !info.IsDir()
}

// ResolveGnomcpBinary resolves the external gooseyard-mcp entrypoint.
func ResolveGnomcpBinary() (string, error) {
	for _, envName := range []string{"GNOMCP_BINARY", "GOOSEYARD_MCP_BINARY"} {
		if configured := strings.TrimSpace(os.Getenv(envName)); configured != "" {
			if !fileExists(configured) {
				return "", fmt.Errorf("%s: file not found at %s", envName, configured)
			}
			return configured, nil
		}
	}

	var candidates []string
	if cwd, err := os.Getwd(); err == nil && cwd != "" {
		for dir := cwd; ; dir = filepath.Dir(dir) {
			candidates = append(candidates, filepath.Join(dir, ".gooseyard-mcp", "dist", "src", "index.js"))
			parent := filepath.Dir(dir)
			candidates = append(candidates,
				filepath.Join(parent, "Gooseyard-Mcp", "dist", "src", "index.js"),
				filepath.Join(parent, "gooseyard-mcp", "dist", "src", "index.js"),
			)
			if parent == dir {
				break
			}
		}
	}

	if installDir := strings.TrimSpace(os.Getenv("GOOSEYARD_INSTALL_DIR")); installDir != "" {
		candidates = append(candidates, filepath.Join(installDir, "dist", "src", "index.js"))
	}
	if xdgData := strings.TrimSpace(os.Getenv("XDG_DATA_HOME")); xdgData != "" {
		candidates = append(candidates, filepath.Join(xdgData, "gooseyard-mcp", "dist", "src", "index.js"))
	}
	if home, err := os.UserHomeDir(); err == nil && home != "" {
		candidates = append(candidates, filepath.Join(home, ".local", "share", "gooseyard-mcp", "dist", "src", "index.js"))
	}

	if root := ResolveRepoRoot(); root != "" {
		candidates = append(candidates,
			filepath.Join(root, ".gooseyard-mcp", "dist", "src", "index.js"),
			filepath.Join(filepath.Dir(root), "Gooseyard-Mcp", "dist", "src", "index.js"),
			filepath.Join(filepath.Dir(root), "gooseyard-mcp", "dist", "src", "index.js"),
			filepath.Join(root, "dist", "src", "index.js"),
		)
	}

	for _, candidate := range candidates {
		if fileExists(candidate) {
			return candidate, nil
		}
	}

	if linked, err := exec.LookPath("gooseyard-mcp"); err == nil && linked != "" {
		return linked, nil
	}

	return "", errors.New("gooseyard-mcp entrypoint not found: run bash scripts/install-mcp.sh (or npm run install:mcp)")
}

// ResolveIndexerBinary discovers a sibling or installed gooseyard indexer CLI binary.
func ResolveIndexerBinary() string {
	if configured := strings.TrimSpace(os.Getenv("GNO_INDEXER_BIN")); configured != "" {
		return configured
	}
	if root := ResolveRepoRoot(); root != "" {
		parent := filepath.Dir(root)
		for _, sib := range []string{"Indexer", "gooseyard-indexer", "indexer"} {
			for _, rel := range []string{"gooseyard", filepath.Join("bin", "gooseyard")} {
				candidate := filepath.Join(parent, sib, rel)
				if info, err := os.Stat(candidate); err == nil && !info.IsDir() && info.Mode()&0o111 != 0 {
					return candidate
				}
			}
		}
	}
	return ""
}

// ResolveIndexerDB discovers a local gno-index.db SQLite index when GNO_INDEXER_DB is unset.
func ResolveIndexerDB(indexerBin string) string {
	if configured := strings.TrimSpace(os.Getenv("GNO_INDEXER_DB")); configured != "" {
		return configured
	}
	var candidates []string
	if indexerBin != "" {
		binDir := filepath.Dir(indexerBin)
		candidates = append(candidates,
			filepath.Join(binDir, "data", "gno-index.db"),
			filepath.Join(binDir, "gno-index.db"),
			filepath.Join(filepath.Dir(binDir), "data", "gno-index.db"),
		)
	}
	if root := ResolveRepoRoot(); root != "" {
		parent := filepath.Dir(root)
		for _, sib := range []string{"Indexer", "gooseyard-indexer", "indexer"} {
			candidates = append(candidates,
				filepath.Join(parent, sib, "data", "gno-index.db"),
				filepath.Join(parent, sib, "gno-index.db"),
			)
		}
	}
	for _, candidate := range candidates {
		if fileExists(candidate) {
			return candidate
		}
	}
	return ""
}

func buildChildEnv(repoRoot string) []string {
	env := os.Environ()
	hasEnv := func(key string) bool {
		return strings.TrimSpace(os.Getenv(key)) != ""
	}
	if !hasEnv("GOOSEYARD_CATALOG_PATH") && repoRoot != "" {
		catalogPath := filepath.Join(repoRoot, "api", "catalog_data.json")
		if fileExists(catalogPath) {
			env = append(env, "GOOSEYARD_CATALOG_PATH="+catalogPath)
		}
	}
	indexerBin := ResolveIndexerBinary()
	if !hasEnv("GNO_INDEXER_BIN") && indexerBin != "" {
		env = append(env, "GNO_INDEXER_BIN="+indexerBin)
	}
	if !hasEnv("GNO_INDEXER_DB") {
		if dbPath := ResolveIndexerDB(indexerBin); dbPath != "" {
			env = append(env, "GNO_INDEXER_DB="+dbPath)
		}
	}
	return env
}

// Connect starts the external gooseyard-mcp server and establishes a stdio session.
func Connect(ctx context.Context, binaryPath string) (*Client, error) {
	if binaryPath == "" {
		return nil, errors.New("MCP entrypoint is required")
	}
	var cmd *exec.Cmd
	lower := strings.ToLower(binaryPath)
	if strings.HasSuffix(lower, ".js") || strings.HasSuffix(lower, ".mjs") || strings.HasSuffix(lower, ".cjs") {
		cmd = exec.Command("node", binaryPath)
	} else {
		cmd = exec.Command(binaryPath)
	}
	repoRoot := ResolveRepoRoot()
	if repoRoot != "" {
		cmd.Dir = repoRoot
	}
	cmd.Env = buildChildEnv(repoRoot)
	cmd.Stderr = os.Stderr

	implementation := &sdkmcp.Implementation{Name: "gooseyard-go-client", Version: "2.0.0"}
	client := sdkmcp.NewClient(implementation, nil)
	session, err := client.Connect(ctx, &sdkmcp.CommandTransport{Command: cmd}, nil)
	if err != nil {
		return nil, fmt.Errorf("connect to gooseyard-mcp: %w", err)
	}
	return &Client{session: session}, nil
}

// Close ends the MCP subprocess connection.
func (c *Client) Close() error {
	if c == nil || c.session == nil {
		return nil
	}
	return c.session.Close()
}

// Tools returns all tools advertised by the MCP server.
func (c *Client) Tools(ctx context.Context) ([]*sdkmcp.Tool, error) {
	if c == nil || c.session == nil {
		return nil, errors.New("MCP client is not connected")
	}
	var tools []*sdkmcp.Tool
	for tool, err := range c.session.Tools(ctx, nil) {
		if err != nil {
			return nil, err
		}
		tools = append(tools, tool)
	}
	return tools, nil
}

// CallTool invokes an MCP tool and returns a text representation of the result.
func (c *Client) CallTool(ctx context.Context, name string, args any) (string, error) {
	if c == nil || c.session == nil {
		return "", errors.New("MCP client is not connected")
	}
	result, err := c.session.CallTool(ctx, &sdkmcp.CallToolParams{Name: name, Arguments: args})
	if err != nil {
		return "", err
	}

	var text string
	for _, content := range result.Content {
		if item, ok := content.(*sdkmcp.TextContent); ok {
			if text != "" {
				text += "\n"
			}
			text += item.Text
		}
	}
	if text == "" {
		raw, err := json.Marshal(result)
		if err != nil {
			return "", err
		}
		text = string(raw)
	}
	if result.IsError {
		return "", errors.New(text)
	}
	return text, nil
}

// FormatToolResult provides a stable string representation for Claude helpers.
func FormatToolResult(result *sdkmcp.CallToolResult) string {
	if result == nil {
		return ""
	}
	var text string
	for _, content := range result.Content {
		if item, ok := content.(*sdkmcp.TextContent); ok {
			if text != "" {
				text += "\n"
			}
			text += item.Text
		}
	}
	if text != "" {
		return text
	}
	raw, err := json.Marshal(result)
	if err != nil {
		return ""
	}
	return string(raw)
}
