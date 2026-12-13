package gno

import (
	"context"
	"os"
	"path/filepath"
	"testing"
)

func BenchmarkResolveEnvAndModCache(b *testing.B) {
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		_, _ = resolveGnoBinary()
		_ = resolveGoRoot()
		_ = resolveModCacheDirs()
	}
}

func BenchmarkPrepareSandboxGnoHome(b *testing.B) {
	tmpRoot := b.TempDir()
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		runDir := filepath.Join(tmpRoot, "run")
		_ = os.MkdirAll(runDir, 0o700)
		_, err := prepareSandboxGnoHome(runDir)
		if err != nil {
			b.Fatal(err)
		}
		_ = os.RemoveAll(runDir)
	}
}

func BenchmarkGnoBuildCached(b *testing.B) {
	tmp := b.TempDir()
	fakeGno := filepath.Join(tmp, "gno")
	fakeGnoRoot := filepath.Join(tmp, "gnoroot")
	_ = os.MkdirAll(filepath.Join(fakeGnoRoot, "gnovm", "stdlibs"), 0o755)
	_ = os.WriteFile(fakeGno, []byte("#!/bin/sh\necho ok\n"), 0o755)
	b.Setenv("GNO_BINARY", fakeGno)
	b.Setenv("GNOROOT", fakeGnoRoot)
	b.Setenv("GNO_SANDBOX_BACKEND", "rlimit")
	b.Setenv("GOOSEYARD_CONTAINER", "1")
	b.Setenv("GOOSEYARD_REQUIRE_CGROUP", "0")
	b.Setenv("GNO_DISABLE_RESULT_CACHE", "")
	src := "package bench\nfunc Add(a, b int) int { return a + b }\n"
	_ = Build(context.Background(), "benchcache", src)
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		res := Build(context.Background(), "benchcache", src)
		if res.Status != "passed" {
			b.Fatalf("expected passed, got %+v", res)
		}
	}
}
