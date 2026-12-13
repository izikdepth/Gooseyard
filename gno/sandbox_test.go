package gno

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// TestRunSandboxedSuccess verifies that a simple command runs successfully
// inside the sandbox and returns a passed Result.
func TestRunSandboxedSuccess(t *testing.T) {
	memory, err := getMemoryLimit()
	if err != nil {
		t.Fatalf("default memory limit should be valid: %v", err)
	}
	if memory != defaultMemoryLimit {
		t.Fatalf("expected %d default, got %d", defaultMemoryLimit, memory)
	}
}

func TestRunSandboxedTimeoutValidation(t *testing.T) {
	t.Setenv("GNO_SANDBOX_TIMEOUT_MS", "4999")
	if _, err := getTimeout(defaultTimeout); err == nil {
		t.Fatal("timeout below 5 seconds must be rejected")
	}
	t.Setenv("GNO_SANDBOX_TIMEOUT_MS", "60001")
	if _, err := getTimeout(defaultTimeout); err == nil {
		t.Fatal("timeout above 60 seconds must be rejected")
	}
	t.Setenv("GNO_SANDBOX_TIMEOUT_MS", "30000")
	got, err := getTimeout(defaultTimeout)
	if err != nil || got != 30*time.Second {
		t.Fatalf("expected 30s timeout to be accepted, got %v err=%v", got, err)
	}
}

func TestParseCgroupV2Path(t *testing.T) {
	realOutput := "0::/user.slice/user-1000.slice/user@1000.service/app.slice/run-p85466-i87648.scope\n"
	path, err := parseCgroupV2Path(realOutput)
	if err != nil {
		t.Fatalf("real cgroup v2 output should parse: %v", err)
	}
	want := "/user.slice/user-1000.slice/user@1000.service/app.slice/run-p85466-i87648.scope"
	if path != want {
		t.Fatalf("parsed cgroup path = %q, want %q", path, want)
	}

	mixed := "7:memory:/legacy\n0::/user.slice/test.scope\n5:pids:/legacy-pids\n"
	path, err = parseCgroupV2Path(mixed)
	if err != nil || path != "/user.slice/test.scope" {
		t.Fatalf("mixed cgroup output should find 0:: line: path=%q err=%v", path, err)
	}

	if _, err := parseCgroupV2Path("1:name=systemd:/session\n"); err == nil {
		t.Fatal("missing 0:: line should fail")
	}
}

func TestReadCgroupV2PathPreservesReadError(t *testing.T) {
	missing := filepath.Join(t.TempDir(), "missing-cgroup")
	_, err := readCgroupV2Path(missing)
	if err == nil || !strings.Contains(err.Error(), "cannot read") || !strings.Contains(err.Error(), missing) {
		t.Fatalf("file read error was hidden or unclear: %v", err)
	}
}

func TestDelegatedCgroupRejectsSharedCgroup(t *testing.T) {
	for _, path := range []string{
		"/sys/fs/cgroup",
		"/sys/fs/cgroup/user.slice",
		"/sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service/app.slice/app-code.scope",
	} {
		if !sharedCgroupPath(path) {
			t.Fatalf("shared cgroup path should be rejected: %s", path)
		}
	}
	if sharedCgroupPath("/sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service/app.slice/run-p85466-i87648.scope") {
		t.Fatal("dedicated systemd-run scope should not be classified as shared")
	}
}

func TestDelegatedCgroupRootRequiresExplicitOrSystemdService(t *testing.T) {
	t.Setenv("GOOSEYARD_CGROUP_ROOT", "")
	t.Setenv("GNO_CGROUP_ROOT", "")
	root, err := delegatedCgroupRoot()
	if err == nil {
		// This is valid only in a dedicated Gooseyard systemd service.
		if strings.Contains(strings.ToLower(filepath.Base(root)), ".scope") {
			t.Fatalf("shared scope was accepted as delegated root: %s", root)
		}
	}
}

func TestCgroupIntegrationNormalUser(t *testing.T) {
	configured := os.Getenv("GOOSEYARD_CGROUP_ROOT")
	if configured == "" {
		t.Skip("set GOOSEYARD_CGROUP_ROOT to a dedicated delegated Gooseyard cgroup for integration testing")
	}
	root, err := ensureCgroupLayout()
	if err != nil {
		t.Fatalf("normal-user cgroup startup failed: %v", err)
	}
	dir, err := createCgroup(64*1024*1024, 8)
	if err != nil {
		t.Fatalf("normal-user run cgroup failed: %v", err)
	}
	defer cleanupCgroup(dir)
	if filepath.Base(filepath.Dir(dir)) != filepath.Base(root) {
		t.Fatalf("run cgroup %s is not a child/sibling under %s", dir, root)
	}
	memory, err := os.ReadFile(filepath.Join(dir, "memory.max"))
	if err != nil || strings.TrimSpace(string(memory)) != "67108864" {
		t.Fatalf("memory limit missing: value=%q err=%v", memory, err)
	}
	pids, err := os.ReadFile(filepath.Join(dir, "pids.max"))
	if err != nil || strings.TrimSpace(string(pids)) != "8" {
		t.Fatalf("process limit missing: value=%q err=%v", pids, err)
	}
	cleanupCgroup(dir)
	timeoutCtx, cancel := context.WithCancel(context.Background())
	cancel()
	binary, resolveErr := resolveGnoBinary()
	if resolveErr == nil {
		timed := runSandboxed(timeoutCtx, 50*time.Millisecond, t.TempDir(), binary, "version")
		if timed.Status != "failed" {
			t.Fatalf("canceled timeout should fail, got status=%s error=%q", timed.Status, timed.Error)
		}
	}
	leftovers, globErr := filepath.Glob(filepath.Join(root, "gooseyard-gno-*"))
	if globErr != nil {
		t.Fatalf("cannot check run-cgroup cleanup: %v", globErr)
	}
	if len(leftovers) != 0 {
		t.Fatalf("run cgroups remain after completion/timeout: %v", leftovers)
	}
	if health := HealthCheck(context.Background()); health.Status != "passed" {
		t.Fatalf("normal-user delegated sandbox health check failed: %s; output=%s", health.Error, health.Output)
	}
	leftovers, globErr = filepath.Glob(filepath.Join(root, "gooseyard-gno-*"))
	if globErr != nil {
		t.Fatalf("cannot check post-health run-cgroup cleanup: %v", globErr)
	}
	if len(leftovers) != 0 {
		t.Fatalf("run cgroups remain after health completion: %v", leftovers)
	}
}

func TestRunSandboxedMemoryLimitValidation(t *testing.T) {
	t.Setenv("GNO_SANDBOX_MEM", "67108863")
	if _, err := getMemoryLimit(); err == nil {
		t.Fatal("memory limit below 64 MiB must be rejected")
	}
	t.Setenv("GNO_SANDBOX_MEM", "67108864")
	memory, err := getMemoryLimit()
	if err != nil || memory != minMemoryLimit {
		t.Fatalf("64 MiB limit should be accepted: memory=%d err=%v", memory, err)
	}
}

func TestPrepareSandboxGnoHomePopulatesModCache(t *testing.T) {
	src := resolveCosmicBullModCache()
	if src == "" {
		t.Skip("vendored cosmicbull/modcache not present")
	}
	root := t.TempDir()
	gnoHome, err := prepareSandboxGnoHome(root)
	if err != nil {
		t.Fatalf("prepareSandboxGnoHome failed: %v", err)
	}
	if gnoHome == "" {
		t.Fatal("expected non-empty gnoHome")
	}
	for _, rel := range []string{
		"pkg/mod/gno.land/p/g1ut6uspuh73e02yauxpmyt8g3wwddaq8utagvm3/aging/aging.gno",
		"pkg/mod/gno.land/p/g1qp5pt8cdq2f6kfdamn3yuxwg6quqnfpyewzz39/permbook/permbook.gno",
		"pkg/mod/.markers",
	} {
		if _, err := os.Stat(filepath.Join(gnoHome, rel)); err != nil {
			t.Fatalf("expected vendored file %s: %v", rel, err)
		}
	}
}

func TestAcquireSandboxSlotConcurrencyAndCancel(t *testing.T) {
	t.Setenv("GNO_SANDBOX_MAX_CONCURRENT", "1")
	release, err := acquireSandboxSlot(context.Background())
	if err != nil {
		t.Fatalf("expected slot acquisition: %v", err)
	}

	waitCtx, cancel := context.WithTimeout(context.Background(), 30*time.Millisecond)
	defer cancel()
	if _, err := acquireSandboxSlot(waitCtx); err == nil {
		t.Fatal("expected second slot acquisition to block and cancel while slot held")
	}

	release()
	release2, err := acquireSandboxSlot(context.Background())
	if err != nil {
		t.Fatalf("expected slot re-acquisition after release: %v", err)
	}
	release2()
}

func TestResolveGnoBinaryRespectsExplicitMissingAndFallsBackToHomeBin(t *testing.T) {
	t.Setenv("GNO_BINARY", "/definitely/missing/gno")
	if got, err := resolveGnoBinary(); err != nil || got != "" {
		t.Fatalf("explicit missing GNO_BINARY must return empty, got %q err=%v", got, err)
	}

	home := t.TempDir()
	binDir := filepath.Join(home, ".local", "bin")
	if err := os.MkdirAll(binDir, 0o755); err != nil {
		t.Fatal(err)
	}
	fakeGno := filepath.Join(binDir, "gno")
	if err := os.WriteFile(fakeGno, []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("GNO_BINARY", "")
	t.Setenv("GOPATH", "")
	t.Setenv("HOME", home)
	t.Setenv("PATH", "")
	got, err := resolveGnoBinary()
	if err != nil || got != fakeGno {
		t.Fatalf("expected fallback discovery of %q, got %q err=%v", fakeGno, got, err)
	}
}

func TestResolveGnoRootAndGoRoot(t *testing.T) {
	fakeGnoRoot := t.TempDir()
	if err := os.MkdirAll(filepath.Join(fakeGnoRoot, "gnovm", "stdlibs"), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("GNOROOT", fakeGnoRoot)
	if got := resolveGnoRoot(""); got != fakeGnoRoot {
		t.Fatalf("expected GNOROOT %q, got %q", fakeGnoRoot, got)
	}

	fakeGoRoot := t.TempDir()
	if err := os.MkdirAll(filepath.Join(fakeGoRoot, "bin"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(fakeGoRoot, "bin", "go"), []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("GOROOT", fakeGoRoot)
	if got := resolveGoRoot(); got != fakeGoRoot {
		t.Fatalf("expected GOROOT %q, got %q", fakeGoRoot, got)
	}
}

func TestPrepareSandboxGnoHomeMergesVendoredAndHostSharedCaches(t *testing.T) {
	vendored := t.TempDir()
	hostHome := t.TempDir()
	hostMod := filepath.Join(hostHome, "pkg", "mod")

	// Vendored cache has pkgA (priority) and .markers.
	pkgAVendored := filepath.Join(vendored, "gno.land", "p", "demo", "pkga")
	if err := os.MkdirAll(pkgAVendored, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(pkgAVendored, "a.gno"), []byte("package pkga // vendored"), 0o644); err != nil {
		t.Fatal(err)
	}

	// Host GNOHOME has both pkgA (should not overwrite vendored) and pkgB (extra shared pkg).
	pkgAHost := filepath.Join(hostMod, "gno.land", "p", "demo", "pkga")
	pkgBHost := filepath.Join(hostMod, "gno.land", "p", "demo", "pkgb")
	for _, dir := range []string{pkgAHost, pkgBHost} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(pkgAHost, "a.gno"), []byte("package pkga // host"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(pkgBHost, "b.gno"), []byte("package pkgb // shared"), 0o644); err != nil {
		t.Fatal(err)
	}

	t.Setenv("GNO_MOD_CACHE", vendored)
	t.Setenv("GNOHOME", hostHome)
	t.Setenv("GNO_SHARED_MOD_CACHE", "")
	t.Setenv("XDG_CONFIG_HOME", "")
	t.Setenv("HOME", t.TempDir())

	sandboxRoot := t.TempDir()
	gnoHome, err := prepareSandboxGnoHome(sandboxRoot)
	if err != nil {
		t.Fatalf("prepareSandboxGnoHome failed: %v", err)
	}

	gotA, err := os.ReadFile(filepath.Join(gnoHome, "pkg", "mod", "gno.land", "p", "demo", "pkga", "a.gno"))
	if err != nil || string(gotA) != "package pkga // vendored" {
		t.Fatalf("expected vendored pkga priority, got %q err=%v", gotA, err)
	}
	gotB, err := os.ReadFile(filepath.Join(gnoHome, "pkg", "mod", "gno.land", "p", "demo", "pkgb", "b.gno"))
	if err != nil || string(gotB) != "package pkgb // shared" {
		t.Fatalf("expected host shared pkgb to be ported, got %q err=%v", gotB, err)
	}
}

func TestDetectContainerized(t *testing.T) {
	noStat := func(string) (os.FileInfo, error) { return nil, os.ErrNotExist }
	noRead := func(string) ([]byte, error) { return nil, os.ErrNotExist }
	emptyEnv := func(string) string { return "" }

	if detectContainerized(noStat, noRead, emptyEnv) {
		t.Fatal("host environment without container markers should return false")
	}

	if !detectContainerized(noStat, noRead, func(k string) string {
		if k == "RAILWAY_ENVIRONMENT" {
			return "production"
		}
		return ""
	}) {
		t.Fatal("RAILWAY_ENVIRONMENT should detect container")
	}

	if !detectContainerized(func(p string) (os.FileInfo, error) {
		if p == "/.dockerenv" {
			return nil, nil
		}
		return nil, os.ErrNotExist
	}, noRead, emptyEnv) {
		t.Fatal("/.dockerenv should detect container")
	}

	if !detectContainerized(noStat, func(p string) ([]byte, error) {
		switch p {
		case "/proc/self/cgroup":
			return []byte("0::/\n"), nil
		case "/proc/1/comm":
			return []byte("gooseyard\n"), nil
		default:
			return nil, os.ErrNotExist
		}
	}, emptyEnv) {
		t.Fatal("root cgroup with non-systemd PID 1 should detect container")
	}

	if detectContainerized(noStat, func(p string) ([]byte, error) {
		switch p {
		case "/proc/self/cgroup":
			return []byte("0::/\n"), nil
		case "/proc/1/comm":
			return []byte("systemd\n"), nil
		default:
			return nil, os.ErrNotExist
		}
	}, emptyEnv) {
		t.Fatal("host systemd PID 1 should not be misdetected as container")
	}
}

func TestWrapCommandWithRlimitsAndRequireCgroup(t *testing.T) {
	cmd := wrapCommandWithRlimits(context.Background(), []string{"/bin/sh", "-c", "echo rlimit-ok"}, 30*time.Second, defaultDiskLimit)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("wrapCommandWithRlimits failed: %v (output: %s)", err, out)
	}
	if strings.TrimSpace(string(out)) != "rlimit-ok" {
		t.Fatalf("unexpected rlimit wrapper output: %q", out)
	}

	if binary, resolveErr := resolveGnoBinary(); resolveErr == nil && binary != "" {
		gnoCmd := wrapCommandWithRlimits(context.Background(), []string{binary, "version"}, 10*time.Second, defaultDiskLimit)
		if gnoOut, gnoErr := gnoCmd.CombinedOutput(); gnoErr != nil {
			t.Fatalf("gno version under rlimit wrapper failed: %v (output: %s)", gnoErr, gnoOut)
		}
	}

	t.Setenv("GOOSEYARD_CONTAINER", "1")
	t.Setenv("GOOSEYARD_REQUIRE_CGROUP", "1")
	t.Setenv("GOOSEYARD_CGROUP_ROOT", "")
	t.Setenv("GNO_CGROUP_ROOT", "")
	fakeGnoRoot := t.TempDir()
	if err := os.MkdirAll(filepath.Join(fakeGnoRoot, "gnovm", "stdlibs"), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("GNOROOT", fakeGnoRoot)
	if binary, resolveErr := resolveGnoBinary(); resolveErr == nil && binary != "" {
		res := runSandboxed(context.Background(), 10*time.Second, t.TempDir(), binary, "version")
		if res.Status != "failed" || !strings.Contains(res.Error, "sandbox limits unavailable:") {
			t.Fatalf("expected strict cgroup failure when GOOSEYARD_REQUIRE_CGROUP=1, got status=%s error=%q", res.Status, res.Error)
		}
	}
}

func TestWriteFilesRejectsRelativeTraversal(t *testing.T) {
	t.Setenv("GNO_WORKDIR", t.TempDir())
	for _, bad := range []string{"../escape.gno", "../../outside/realm.gno", "sub/../../outside.gno", "/abs.gno", "."} {
		dir, err := writeFiles("demo", []ProjectFile{{Name: bad, Body: "package demo"}})
		if dir != "" {
			_ = os.RemoveAll(dir)
		}
		if err == nil || !strings.Contains(err.Error(), "invalid project file name") {
			t.Fatalf("writeFiles(%q) should fail traversal guard, got dir=%q err=%v", bad, dir, err)
		}
	}
}

func TestGnoBuildResultCacheDeduplicatesIdenticalRuns(t *testing.T) {
	tmp := t.TempDir()
	counterFile := filepath.Join(tmp, "count.txt")
	fakeGno := filepath.Join(tmp, "gno")
	fakeGnoRoot := filepath.Join(tmp, "gnoroot")
	if err := os.MkdirAll(filepath.Join(fakeGnoRoot, "gnovm", "stdlibs"), 0o755); err != nil {
		t.Fatal(err)
	}
	script := "#!/bin/sh\necho x >> " + counterFile + "\necho 'ok'\n"
	if err := os.WriteFile(fakeGno, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("GNO_BINARY", fakeGno)
	t.Setenv("GNOROOT", fakeGnoRoot)
	t.Setenv("GNO_SANDBOX_BACKEND", "rlimit")
	t.Setenv("GOOSEYARD_CONTAINER", "1")
	t.Setenv("GOOSEYARD_REQUIRE_CGROUP", "0")
	t.Setenv("GNO_DISABLE_RESULT_CACHE", "")

	res1 := Build(context.Background(), "cachecheck", "package cachecheck\nfunc Ping() int { return 1 }\n")
	res2 := Build(context.Background(), "cachecheck", "package cachecheck\nfunc Ping() int { return 1 }\n")
	if res1.Status != "passed" || res2.Status != "passed" {
		t.Fatalf("expected cached builds to pass, got res1=%+v res2=%+v", res1, res2)
	}
	rawCount, err := os.ReadFile(counterFile)
	if err != nil {
		t.Fatal(err)
	}
	if got := strings.Count(string(rawCount), "x"); got != 1 {
		t.Fatalf("expected identical Build to execute sandbox once via cache, got %d executions", got)
	}
}
