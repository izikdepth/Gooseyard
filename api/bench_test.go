package api

import (
	"bytes"
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func BenchmarkSearchCosmicBullCatalog(b *testing.B) {
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		res := SearchCosmicBullCatalog("escrow payment vault treasury", "onyx-1", "package", 8)
		if len(res) == 0 {
			b.Fatal("expected catalog search results")
		}
	}
}

func BenchmarkFormatCosmicBullDiscoveryContext(b *testing.B) {
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		out := FormatCosmicBullDiscoveryContext("onyx-1", "build invoice subscription escrow", 10000, true)
		if len(out) == 0 {
			b.Fatal("expected discovery context")
		}
	}
}

func BenchmarkHandleAssetCatalogHTTP(b *testing.B) {
	b.Setenv("GOOSEYARD_API_RATE_LIMIT", "1000000000")
	srv := New(nil)
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		req := httptest.NewRequest(http.MethodGet, "/api/assets/catalog?network=onyx-1&q=escrow", nil)
		req.Header.Set("Accept-Encoding", "gzip")
		rec := httptest.NewRecorder()
		srv.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			b.Fatalf("status=%d", rec.Code)
		}
		if i == 0 {
			b.ReportMetric(float64(rec.Body.Len()), "wire_bytes")
		}
	}
}

func BenchmarkServeFrontendJS304ETag(b *testing.B) {
	b.Setenv("GOOSEYARD_API_RATE_LIMIT", "1000000000")
	srv := New(nil)
	frontendDir, err := filepath.Abs("../frontend")
	if err != nil {
		b.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(frontendDir, "js", "views", "workspace.js")); err != nil {
		b.Skip("frontend dir not found")
	}
	srv.FrontendDir = frontendDir
	warmReq := httptest.NewRequest(http.MethodGet, "/js/views/workspace.js", nil)
	warmRec := httptest.NewRecorder()
	srv.ServeHTTP(warmRec, warmReq)
	etag := warmRec.Header().Get("ETag")
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		req := httptest.NewRequest(http.MethodGet, "/js/views/workspace.js", nil)
		req.Header.Set("If-None-Match", etag)
		rec := httptest.NewRecorder()
		srv.ServeHTTP(rec, req)
		if rec.Code != http.StatusNotModified {
			b.Fatalf("expected 304, got %d", rec.Code)
		}
	}
}

func BenchmarkServeFrontendJSGzip(b *testing.B) {
	b.Setenv("GOOSEYARD_API_RATE_LIMIT", "1000000000")
	srv := New(nil)
	frontendDir, err := filepath.Abs("../frontend")
	if err != nil {
		b.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(frontendDir, "js", "views", "workspace.js")); err != nil {
		b.Skip("frontend dir not found")
	}
	srv.FrontendDir = frontendDir
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		req := httptest.NewRequest(http.MethodGet, "/js/views/workspace.js", nil)
		req.Header.Set("Accept-Encoding", "gzip")
		rec := httptest.NewRecorder()
		srv.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			b.Fatalf("status=%d", rec.Code)
		}
		if i == 0 {
			b.ReportMetric(float64(rec.Body.Len()), "wire_bytes")
		}
	}
}

func BenchmarkPruneGnoImports(b *testing.B) {
	src := `package vault

import (
	"gno.land/p/nt/avl/v0"
	"gno.land/p/nt/ufmt/v0"
	"chain/runtime"
	"strings"
)

func Info() string {
	_ = runtime.OriginCaller()
	return ufmt.Sprintf("ok")
}
`
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		_, changed, _ := pruneGnoImports(src, "vault", true)
		if !changed {
			b.Fatal("expected unused imports pruned")
		}
	}
}

func BenchmarkParseGeneratedOperations(b *testing.B) {
	var msg bytes.Buffer
	msg.WriteString("```json\n{\"summary\":\"ok\",\"operations\":[{\"op\":\"create\",\"path\":\"vault/vault.gno\",\"content\":\"package vault\\nfunc Hello() string { return \\\"hi\\\" }\\n\",\"reason\":\"init\"},{\"op\":\"create\",\"path\":\"tests/vault_test.gno\",\"content\":\"package vault\\nimport \\\"testing\\\"\\nfunc TestHello(t *testing.T) {}\\n\",\"reason\":\"tests\"}]}\n```")
	raw := msg.String()
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		parsed, _, err := parseGeneratedOperations(raw)
		if err != nil || len(parsed.Operations) != 2 {
			b.Fatalf("parse failed: %v", err)
		}
	}
}

func BenchmarkValidateGenerateOperations(b *testing.B) {
	ops := []GenerationOperation{
		{Op: "create", Path: "vault/vault.gno", Content: "package vault\nfunc Hello() string { return \"hi\" }\n", Reason: "init"},
		{Op: "create", Path: "tests/vault_test.gno", Content: "package vault\nimport \"testing\"\nfunc TestHello(t *testing.T) {}\n", Reason: "tests"},
	}
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		out, _ := validateGenerateOperations(ops, "create", map[string]struct{}{})
		if len(out) != 2 {
			b.Fatalf("expected 2 ops, got %d", len(out))
		}
	}
}

var _ = context.Background
