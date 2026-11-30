package gno

// Sandboxed toolchain execution. AI-generated source is untrusted: every
// build/test run executes it inside an ephemeral filesystem-and-network
// jail (bubblewrap when available, podman otherwise) that is created for
// the run and destroyed when it finishes. The toolchain itself is never
// copied or installed per run: the host's gno/go/vet binaries are bind-
// mounted read-only into the sandbox, so toolchain updates apply to the
// next run automatically.
//
// Configuration (environment):
//
//	GNO_SANDBOX                auto (default) | bwrap | podman | none
//	GNO_SANDBOX_MEMORY_MB      memory cap per run, default 512, 0 disables
//	GNO_SANDBOX_CONCURRENCY    max parallel toolchain runs, default 4
//	GNO_SANDBOX_TIMEOUT_SECONDS hard cap per run, default: the caller's timeout
//	GNO_SANDBOX_IMAGE          podman image, default fedora:latest

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

const (
	envSandbox        = "GNO_SANDBOX"
	envSandboxMemory  = "GNO_SANDBOX_MEMORY_MB"
	envSandboxConc    = "GNO_SANDBOX_CONCURRENCY"
	envSandboxTimeout = "GNO_SANDBOX_TIMEOUT_SECONDS"
	envSandboxImage   = "GNO_SANDBOX_IMAGE"

	defaultSandboxMemoryMB    = 512
	defaultSandboxConcurrency = 4
	defaultPodmanImage        = "fedora:latest"
)

type sandboxConfig struct {
	Kind           string // "none" | "bwrap" | "podman"
	Binary         string // bwrap or podman executable path
	MemoryMB       int    // 0 disables the memory cap
	Concurrency    int
	TimeoutSeconds int    // 0 keeps the caller's timeout
	Image          string // podman only
}

type sandboxEnvGetter func(string) string
type sandboxLookPath func(string) (string, error)

var (
	sandboxOnce       sync.Once
	sandboxConf       sandboxConfig
	sandboxGate       chan struct{}
	sandboxScope      = true // bwrap+systemd-run memory scope; flipped off if the user bus is unavailable
	sandboxScopeMutex sync.Mutex
)

func sandboxConfigFor() sandboxConfig {
	sandboxOnce.Do(func() {
		sandboxConf = resolveSandboxConfig(os.Getenv, exec.LookPath)
		sandboxGate = make(chan struct{}, maxInt(1, sandboxConf.Concurrency))
		if sandboxConf.Kind != "none" {
			memory := "no cap"
			if sandboxConf.MemoryMB > 0 {
				memory = fmt.Sprintf("%d MB", sandboxConf.MemoryMB)
			}
			fmt.Fprintf(os.Stderr, "nubia: sandbox runtime %q (memory cap %s, concurrency %d)\n",
				sandboxConf.Kind, memory, sandboxConf.Concurrency)
		} else {
			fmt.Fprintf(os.Stderr, "nubia: no sandbox runtime found; gno commands run directly on the host\n")
		}
	})
	return sandboxConf
}

func resolveSandboxConfig(getenv sandboxEnvGetter, lookPath sandboxLookPath) sandboxConfig {
	cfg := sandboxConfig{
		MemoryMB:    defaultSandboxMemoryMB,
		Concurrency: defaultSandboxConcurrency,
		Image:       defaultPodmanImage,
	}
	if v := strings.TrimSpace(getenv(envSandboxMemory)); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n >= 0 {
			cfg.MemoryMB = n
		}
	}
	if v := strings.TrimSpace(getenv(envSandboxConc)); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n >= 1 {
			cfg.Concurrency = n
		}
	}
	if v := strings.TrimSpace(getenv(envSandboxTimeout)); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n > 0 {
			cfg.TimeoutSeconds = n
		}
	}
	if v := strings.TrimSpace(getenv(envSandboxImage)); v != "" {
		cfg.Image = v
	}

	mode := strings.ToLower(strings.TrimSpace(getenv(envSandbox)))
	if mode == "" {
		mode = "auto"
	}
	switch mode {
	case "none":
		cfg.Kind = "none"
	case "bwrap":
		cfg.Kind = "bwrap"
		if p, err := lookPath("bwrap"); err == nil {
			cfg.Binary = p
		} else {
			cfg.Kind = "none"
		}
	case "podman":
		cfg.Kind = "podman"
		if p, err := lookPath("podman"); err == nil {
			cfg.Binary = p
		} else {
			cfg.Kind = "none"
		}
	default: // auto: bwrap first, then podman
		if p, err := lookPath("bwrap"); err == nil {
			cfg.Kind = "bwrap"
			cfg.Binary = p
		} else if p, err := lookPath("podman"); err == nil {
			cfg.Kind = "podman"
			cfg.Binary = p
		} else {
			cfg.Kind = "none"
		}
	}
	return cfg
}

func maxInt(a, b int) int {
	if a > b {
		return a
	}
	return b
}

// sandboxedToolchainDirs are the host directories the sandbox mounts
// read-only so the toolchain (gno, go, vet, sh) is available inside.
var sandboxedToolchainDirs = []string{"/usr", "/bin", "/lib", "/lib64"}

func dirIsCovered(dir string) bool {
	for _, base := range append(sandboxedToolchainDirs, "/usr/local") {
		if dir == base || strings.HasPrefix(dir, base+"/") {
			return true
		}
	}
	return false
}

func dirExists(path string) bool {
	info, err := os.Stat(path)
	return err == nil && info.IsDir()
}

// buildBwrapArgs assembles the bubblewrap argv for one ephemeral run.
// When useScope is set, the run is placed inside a systemd user scope so
// the memory cap is enforced by cgroups.
func buildBwrapArgs(cfg sandboxConfig, useScope bool, dir, binary string, args []string) []string {
	argv := []string{cfg.Binary}
	if useScope && cfg.MemoryMB > 0 {
		argv = append(argv,
			"systemd-run", "--user", "--scope",
			"-p", fmt.Sprintf("MemoryMax=%dM", cfg.MemoryMB),
			"-p", "TasksMax=128",
		)
	}
	argv = append(argv,
		"--unshare-all", // pid, net, ipc, uts, cgroup: no network, no host processes
		"--die-with-parent",
		"--new-session",
		"--clearenv",
		"--proc", "/proc",
		"--dev", "/dev",
		"--tmpfs", "/tmp",
		"--tmpfs", "/run",
		"--tmpfs", "/var",
		"--tmpfs", "/home",
	)
	for _, host := range sandboxedToolchainDirs {
		if dirExists(host) {
			argv = append(argv, "--ro-bind", host, host)
		}
	}
	// The gno binary may live outside the standard dirs (e.g. ~/.local/bin):
	// bind its directory read-only so the same absolute path resolves inside.
	gnoDir := filepath.Dir(binary)
	if !dirIsCovered(gnoDir) && dirExists(gnoDir) {
		argv = append(argv, "--ro-bind", gnoDir, gnoDir)
	}
	argv = append(argv, "--bind", dir, "/workspace", "--chdir", "/workspace")
	for _, kv := range sandboxedEnv(gnoDir) {
		k, v := kv[0], kv[1]
		argv = append(argv, "--setenv", k, v)
	}
	argv = append(argv, "--", binary)
	return append(argv, args...)
}

func sandboxedEnv(gnoDir string) [][]string {
	path := "/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
	if !dirIsCovered(gnoDir) {
		path = gnoDir + ":" + path
	}
	return [][]string{
		{"PATH", path},
		{"HOME", "/tmp"},
		{"TMPDIR", "/tmp"},
		{"XDG_CACHE_HOME", "/tmp/.cache"},
		{"GOCACHE", "/tmp/go-cache"},
		{"GOMODCACHE", "/tmp/go-mod"},
		{"GOPATH", "/tmp/go-path"},
		{"GOTMPDIR", "/tmp"},
		// The sandbox has no network and no git: keep the build hermetic.
		{"GOPROXY", "off"},
		{"GOTOOLCHAIN", "local"},
		{"GOFLAGS", "-buildvcs=false"},
		{"CGO_ENABLED", "0"},
	}
}

// buildPodmanArgs assembles an equivalent ephemeral podman run. The image
// supplies the base filesystem; the toolchain comes from the host via
// read-only bind mounts, so no per-run installation happens here either.
func buildPodmanArgs(cfg sandboxConfig, timeout time.Duration, dir, binary string, args []string) []string {
	argv := []string{cfg.Binary, "run", "--rm", "--quiet", "--pull=never",
		"--network=none",
		"--pids-limit=128",
		"--cap-drop=ALL",
		"--security-opt=no-new-privileges",
		"--read-only",
		"--tmpfs", "/tmp:rw,exec,size=536870912",
	}
	if cfg.MemoryMB > 0 {
		argv = append(argv, "--memory="+strconv.Itoa(cfg.MemoryMB)+"m", "--memory-swap="+strconv.Itoa(cfg.MemoryMB)+"m")
	}
	if timeout > 0 {
		argv = append(argv, "--timeout="+strconv.Itoa(int(timeout.Seconds())))
	}
	argv = append(argv, "-w", "/workspace", "-v", dir+":/workspace")
	for _, host := range sandboxedToolchainDirs {
		if dirExists(host) {
			argv = append(argv, "-v", host+":"+host+":ro")
		}
	}
	gnoDir := filepath.Dir(binary)
	if !dirIsCovered(gnoDir) && dirExists(gnoDir) {
		argv = append(argv, "-v", gnoDir+":"+gnoDir+":ro")
	}
	for _, kv := range sandboxedEnv(gnoDir) {
		argv = append(argv, "-e", kv[0]+"="+kv[1])
	}
	argv = append(argv, cfg.Image, binary)
	return append(argv, args...)
}

// acquireGate limits parallel toolchain runs; queued requests fail with a
// friendly error once their context deadline expires.
func acquireGate(ctx context.Context, gate chan struct{}) error {
	select {
	case gate <- struct{}{}:
		return nil
	case <-ctx.Done():
		return fmt.Errorf("test queue is full; try again shortly")
	}
}

// runSandboxed executes one toolchain invocation inside the configured
// sandbox, or directly on the host when no runtime is available.
func runSandboxed(ctx context.Context, timeout time.Duration, dir, binary string, args ...string) Result {
	cfg := sandboxConfigFor()
	return runWithConfig(cfg, sandboxGate, ctx, timeout, dir, binary, args...)
}

func runWithConfig(cfg sandboxConfig, gate chan struct{}, ctx context.Context, timeout time.Duration, dir, binary string, args ...string) Result {
	if cfg.Kind == "none" {
		return runCommand(ctx, timeout, dir, binary, args...)
	}
	if err := acquireGate(ctx, gate); err != nil {
		return Result{Status: "failed", Command: strings.Join(append([]string{binary}, args...), " "), Error: err.Error()}
	}
	defer func() { <-gate }()

	timeoutSeconds := int(timeout.Seconds())
	if cfg.TimeoutSeconds > 0 && cfg.TimeoutSeconds < timeoutSeconds {
		timeoutSeconds = cfg.TimeoutSeconds
	}
	effective := time.Duration(timeoutSeconds) * time.Second

	var argv []string
	switch cfg.Kind {
	case "bwrap":
		argv = buildBwrapArgs(cfg, sandboxScopeEnabled(), dir, binary, args)
	case "podman":
		argv = buildPodmanArgs(cfg, effective, dir, binary, args)
	default:
		return runCommand(ctx, timeout, dir, binary, args...)
	}

	attempt := runSandboxArgvOnce(ctx, effective, dir, argv)
	// The systemd user scope is unavailable for this process (no user bus):
	// retry once without it so the memory cap degrades gracefully.
	if attempt.needsScopeRetry {
		disableSandboxScope()
		fmt.Fprintf(os.Stderr, "nubia: systemd user scope unavailable; running without the memory cap\n")
		attempt = runSandboxArgvOnce(ctx, effective, dir, buildBwrapArgs(cfg, false, dir, binary, args))
	}
	return attempt.result
}

func sandboxScopeEnabled() bool {
	sandboxScopeMutex.Lock()
	defer sandboxScopeMutex.Unlock()
	return sandboxScope
}

func disableSandboxScope() {
	sandboxScopeMutex.Lock()
	sandboxScope = false
	sandboxScopeMutex.Unlock()
}

type sandboxAttempt struct {
	result          Result
	needsScopeRetry bool
}

func runSandboxArgvOnce(ctx context.Context, timeout time.Duration, dir string, argv []string) sandboxAttempt {
	runCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	cmd := exec.CommandContext(runCtx, argv[0], argv[1:]...)
	cmd.Dir = dir
	// Kill the whole process group on timeout/cancel so no sandbox child
	// outlives the request, and bound the wait on lingering pipe holders.
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error {
		if cmd.Process != nil {
			_ = syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
		}
		return cmd.Process.Kill()
	}
	cmd.WaitDelay = 5 * time.Second
	output, err := cmd.CombinedOutput()
	command := strings.Join(argv, " ")
	text := strings.TrimSpace(string(output))
	if runCtx.Err() != nil {
		return sandboxAttempt{result: Result{Status: "failed", Command: command, Output: text, Error: "command timed out"}}
	}
	if err != nil && scopeNeedsRetry(err, text) {
		return sandboxAttempt{needsScopeRetry: true, result: Result{Status: "failed", Command: command, Output: text, Error: err.Error()}}
	}
	if err != nil {
		return sandboxAttempt{result: Result{Status: "failed", Command: command, Output: text, Error: err.Error()}}
	}
	return sandboxAttempt{result: Result{Status: "passed", Command: command, Output: text}}
}

func scopeNeedsRetry(err error, output string) bool {
	if !sandboxScopeEnabled() {
		return false
	}
	combined := strings.ToLower(output + " " + err.Error())
	return strings.Contains(combined, "failed to connect to bus") ||
		strings.Contains(combined, "could not connect to bus") ||
		strings.Contains(combined, "no medium found")
}
