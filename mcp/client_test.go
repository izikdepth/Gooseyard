package mcp

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestResolveGnomcpBinaryPrecedenceAndInstallError(t *testing.T) {
	tmp := t.TempDir()
	entry := filepath.Join(tmp, "dist", "src", "index.js")
	if err := os.MkdirAll(filepath.Dir(entry), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(entry, []byte("// entrypoint"), 0o644); err != nil {
		t.Fatal(err)
	}

	t.Setenv("GNOMCP_BINARY", entry)
	got, err := ResolveGnomcpBinary()
	if err != nil {
		t.Fatalf("expected GNOMCP_BINARY resolution to succeed, got %v", err)
	}
	if got != entry {
		t.Fatalf("expected %q, got %q", entry, got)
	}

	t.Setenv("GNOMCP_BINARY", filepath.Join(tmp, "missing.js"))
	if _, err := ResolveGnomcpBinary(); err == nil || !strings.Contains(err.Error(), "GNOMCP_BINARY") {
		t.Fatalf("expected error mentioning GNOMCP_BINARY, got %v", err)
	}

	// Verify local .gooseyard-mcp discovery inside a working tree without env override.
	t.Setenv("GNOMCP_BINARY", "")
	t.Setenv("GOOSEYARD_MCP_BINARY", "")
	workRoot := t.TempDir()
	localEntry := filepath.Join(workRoot, ".gooseyard-mcp", "dist", "src", "index.js")
	if err := os.MkdirAll(filepath.Dir(localEntry), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(localEntry, []byte("// local external install"), 0o644); err != nil {
		t.Fatal(err)
	}
	origWD, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chdir(origWD) })
	if err := os.Chdir(workRoot); err != nil {
		t.Fatal(err)
	}

	gotLocal, err := ResolveGnomcpBinary()
	if err != nil {
		t.Fatalf("expected .gooseyard-mcp resolution to succeed, got %v", err)
	}
	if gotLocal != localEntry {
		t.Fatalf("expected %q, got %q", localEntry, gotLocal)
	}
}

func TestConnectExternalGooseyardMCPAdvertisesIndexerTools(t *testing.T) {
	t.Setenv("GNOMCP_BINARY", "")
	t.Setenv("GOOSEYARD_MCP_BINARY", "")
	entry, err := ResolveGnomcpBinary()
	if err != nil {
		t.Skipf("external gooseyard-mcp not installed yet: %v", err)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	client, err := Connect(ctx, entry)
	if err != nil {
		t.Fatalf("connect external gooseyard-mcp (%s): %v", entry, err)
	}
	defer func() { _ = client.Close() }()

	tools, err := client.Tools(ctx)
	if err != nil {
		t.Fatalf("list external MCP tools: %v", err)
	}
	names := make(map[string]bool, len(tools))
	for _, tool := range tools {
		names[tool.Name] = true
	}
	for _, expected := range []string{
		"gno_discover_contracts",
		"gno_indexer_search_packages",
		"gno_indexer_package_context",
		"gno_indexer_audit",
		"gno_indexer_testgen",
		"gno_indexer_verify",
		"cosmicbull_search_assets",
		"cosmicbull_get_asset",
	} {
		if !names[expected] {
			t.Fatalf("expected new gooseyard-mcp tool %q in %v", expected, names)
		}
	}
}
