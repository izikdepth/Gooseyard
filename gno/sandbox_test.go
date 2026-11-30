package gno

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"
)

func fakeEnv(values map[string]string) sandboxEnvGetter {
	return func(key string) string { return values[key] }
}

func fakeLookPath(available map[string]string) sandboxLookPath {
	return func(name string) (string, error) {
		if p, ok := available[name]; ok {
			return p, nil
		}
		return "", errors.New("not found")
	}
}

func TestResolveSandboxConfigAutoPrefersBwrap(t *testing.T) {
	cfg := resolveSandboxConfig(fakeEnv(nil), fakeLookPath(map[string]string{
		"bwrap":  "/usr/sbin/bwrap",
		"podman": "/usr/bin/podman",
	}))
	if cfg.Kind != "bwrap" || cfg.Binary != "/usr/sbin/bwrap" {
		t.Fatalf("want bwrap, got %+v", cfg)
	}
	if cfg.MemoryMB != defaultSandboxMemoryMB || cfg.Concurrency != defaultSandboxConcurrency {
		t.Fatalf("unexpected defaults: %+v", cfg)
	}
}

func TestResolveSandboxConfigAutoFallsBackToPodman(t *testing.T) {
	cfg := resolveSandboxConfig(fakeEnv(nil), fakeLookPath(map[string]string{
		"podman": "/usr/bin/podman",
	}))
	if cfg.Kind != "podman" || cfg.Binary != "/usr/bin/podman" {
		t.Fatalf("want podman, got %+v", cfg)
	}
}

func TestResolveSandboxConfigNoneWhenNothingAvailable(t *testing.T) {
	cfg := resolveSandboxConfig(fakeEnv(nil), fakeLookPath(nil))
	if cfg.Kind != "none" {
		t.Fatalf("want none, got %+v", cfg)
	}
}

func TestResolveSandboxConfigExplicitModeRespected(t *testing.T) {
	cfg := resolveSandboxConfig(fakeEnv(map[string]string{"GNO_SANDBOX": "none"}), fakeLookPath(map[string]string{
		"bwrap": "/usr/sbin/bwrap",
	}))
	if cfg.Kind != "none" {
		t.Fatalf("explicit none overridden: %+v", cfg)
	}
}

func TestResolveSandboxConfigEnvOverrides(t *testing.T) {
	cfg := resolveSandboxConfig(fakeEnv(map[string]string{
		"GNO_SANDBOX_MEMORY_MB":       "128",
		"GNO_SANDBOX_CONCURRENCY":     "2",
		"GNO_SANDBOX_TIMEOUT_SECONDS": "45",
		"GNO_SANDBOX_IMAGE":           "nubia/gno-builder",
	}), fakeLookPath(map[string]string{"podman": "/usr/bin/podman"}))
	if cfg.MemoryMB != 128 || cfg.Concurrency != 2 || cfg.TimeoutSeconds != 45 || cfg.Image != "nubia/gno-builder" {
		t.Fatalf("env overrides not applied: %+v", cfg)
	}
}

func TestBuildBwrapArgsMountsToolchainReadOnly(t *testing.T) {
	cfg := sandboxConfig{Kind: "bwrap", Binary: "bwrap", MemoryMB: 512}
	argv := buildBwrapArgs(cfg, true, "/tmp/pkg", "/home/izik/.local/bin/gno", []string{"test", "."})
	joined := strings.Join(argv, " ")
	for _, want := range []string{
		"--unshare-all",
		"--die-with-parent",
		"--clearenv",
		"--ro-bind /usr /usr",
		"--ro-bind /home/izik/.local/bin /home/izik/.local/bin",
		"--bind /tmp/pkg /workspace",
		"--chdir /workspace",
		"--setenv GOPROXY off",
		"--setenv GOTOOLCHAIN local",
		"--setenv GOFLAGS -buildvcs=false",
		"systemd-run --user --scope -p MemoryMax=512M",
		"-- /home/izik/.local/bin/gno test .",
	} {
		if !strings.Contains(joined, want) {
			t.Fatalf("missing %q in: %s", want, joined)
		}
	}
}

func TestBuildBwrapArgsWithoutScope(t *testing.T) {
	cfg := sandboxConfig{Kind: "bwrap", Binary: "bwrap", MemoryMB: 0}
	argv := buildBwrapArgs(cfg, false, "/tmp/pkg", "/usr/bin/gno", []string{"test", "-run", "^$", "."})
	joined := strings.Join(argv, " ")
	if strings.Contains(joined, "systemd-run") {
		t.Fatalf("scope unexpectedly present: %s", joined)
	}
	if strings.Contains(joined, "--ro-bind /usr/bin/gno") {
		t.Fatalf("gno dir under /usr must not be double-bound: %s", joined)
	}
	if !strings.HasSuffix(joined, "-- /usr/bin/gno test -run ^$ .") {
		t.Fatalf("trailing toolchain args wrong: %s", joined)
	}
}

func TestBuildPodmanArgs(t *testing.T) {
	cfg := sandboxConfig{Kind: "podman", Binary: "podman", MemoryMB: 512, Image: "fedora:latest"}
	argv := buildPodmanArgs(cfg, 90*time.Second, "/tmp/pkg", "/usr/bin/gno", []string{"test", "."})
	joined := strings.Join(argv, " ")
	for _, want := range []string{
		"run --rm --quiet --pull=never",
		"--network=none",
		"--memory=512m --memory-swap=512m",
		"--timeout=90",
		"--cap-drop=ALL",
		"--read-only",
		"-w /workspace",
		"-v /tmp/pkg:/workspace",
		"-e GOPROXY=off",
		"fedora:latest /usr/bin/gno test .",
	} {
		if !strings.Contains(joined, want) {
			t.Fatalf("missing %q in: %s", want, joined)
		}
	}
}

func TestAcquireGateRejectsWhenCancelled(t *testing.T) {
	gate := make(chan struct{}, 1)
	if err := acquireGate(context.Background(), gate); err != nil {
		t.Fatalf("first acquire should pass: %v", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if err := acquireGate(ctx, gate); err == nil {
		t.Fatal("second acquire with cancelled context should be rejected")
	}
}

func TestRunSandboxedNoneFallsBackToDirectRun(t *testing.T) {
	cfg := sandboxConfig{Kind: "none"}
	// echo is available everywhere this package's tests can run; the point
	// is that the "none" runtime path delegates to plain execution.
	result := runWithConfig(cfg, nil, context.Background(), 10*time.Second, ".", "/bin/echo", "sandbox", "fallback")
	if result.Status != "passed" || !strings.Contains(result.Output, "sandbox fallback") {
		t.Fatalf("unexpected result: %+v", result)
	}
}

func TestRunSandboxArgvOnceReportsTimeout(t *testing.T) {
	cfg := sandboxConfig{Kind: "bwrap", Binary: "bwrap", MemoryMB: 0}
	// A sandboxed sleep with a near-zero budget must come back as a timeout,
	// proving the process-group kill path works end to end.
	argv := buildBwrapArgs(cfg, false, "/tmp", "/bin/sleep", []string{"30"})
	result := runSandboxArgvOnce(context.Background(), 300*time.Millisecond, "/tmp", argv).result
	if result.Status != "failed" || result.Error != "command timed out" {
		t.Fatalf("unexpected result: %+v", result)
	}
}

// TestLiveSandboxedBuild runs the real gno toolchain inside the detected
// sandbox. It is skipped when gno is not installed locally.
func TestLiveSandboxedBuild(t *testing.T) {
	if _, err := exec.LookPath("gno"); err != nil {
		t.Skip("gno toolchain not installed")
	}
	source := `package realm

func Render(path string) string {
	return "hello " + path
}
`
	result := Build(context.Background(), "sandboxlive", source)
	if result.Status != "passed" {
		t.Fatalf("sandboxed build failed: %+v", result)
	}
	if !strings.Contains(result.Command, "gno test") {
		t.Fatalf("unexpected command: %s", result.Command)
	}
}
