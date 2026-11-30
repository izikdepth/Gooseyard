package gno

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const (
	defaultMemoryLimit  = 128 * 1024 * 1024
	minMemoryLimit      = 64 * 1024 * 1024
	defaultTimeout      = 5 * time.Second
	maxTimeout          = 10 * time.Second
	defaultOutputLimit  = 1024 * 1024
	defaultDiskLimit    = 64 * 1024 * 1024
	defaultProcessLimit = 64
)

func getMemoryLimit() (uint64, error) {
	n, err := envBytes("GNO_SANDBOX_MEM", defaultMemoryLimit)
	if err != nil {
		return 0, err
	}
	if n < minMemoryLimit {
		return 0, fmt.Errorf("sandbox memory limit must be at least %d bytes", minMemoryLimit)
	}
	return n, nil
}

func getTimeout(requested time.Duration) (time.Duration, error) {
	ms := int64(defaultTimeout / time.Millisecond)
	if s := strings.TrimSpace(os.Getenv("GNO_SANDBOX_TIMEOUT_MS")); s != "" {
		n, err := strconv.ParseInt(s, 10, 64)
		if err != nil {
			return 0, fmt.Errorf("invalid GNO_SANDBOX_TIMEOUT_MS: %w", err)
		}
		ms = n
	}
	if ms < 5000 || ms > 10000 {
		return 0, fmt.Errorf("sandbox timeout must be between 5000 and 10000 ms")
	}
	configured := time.Duration(ms) * time.Millisecond
	if requested > 0 && requested < configured {
		configured = requested
	}
	return configured, nil
}

func envBytes(name string, fallback uint64) (uint64, error) {
	s := strings.TrimSpace(os.Getenv(name))
	if s == "" {
		return fallback, nil
	}
	n, err := strconv.ParseUint(s, 10, 64)
	if err != nil {
		return 0, fmt.Errorf("invalid %s: %w", name, err)
	}
	return n, nil
}

func createCgroup(memory uint64, pids int) (string, error) {
	root := "/sys/fs/cgroup"
	probe := filepath.Join(root, "cgroup.controllers")
	if _, err := os.Stat(probe); err != nil {
		return "", fmt.Errorf("cgroup v2 unavailable: %w", err)
	}
	name := fmt.Sprintf("nubia-gno-%d-%d", os.Getpid(), time.Now().UnixNano())
	dir := filepath.Join(root, name)
	if err := os.Mkdir(dir, 0o700); err != nil {
		return "", fmt.Errorf("cannot create cgroup: %w", err)
	}
	cleanup := func() { _ = os.Remove(dir) }
	if err := os.WriteFile(filepath.Join(dir, "memory.max"), []byte(strconv.FormatUint(memory, 10)), 0o600); err != nil {
		cleanup()
		return "", fmt.Errorf("cannot set cgroup memory.max: %w", err)
	}
	if err := os.WriteFile(filepath.Join(dir, "pids.max"), []byte(strconv.Itoa(pids)), 0o600); err != nil {
		cleanup()
		return "", fmt.Errorf("cannot set cgroup pids.max: %w", err)
	}
	return dir, nil
}

func cgroupAdd(dir string, pid int) error {
	return os.WriteFile(filepath.Join(dir, "cgroup.procs"), []byte(strconv.Itoa(pid)), 0o600)
}

func killProcessGroup(cmd *exec.Cmd) {
	if cmd.Process != nil {
		_ = syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
	}
}

func runSandboxed(ctx context.Context, requested time.Duration, workDir string, binary string, args ...string) Result {
	command := strings.Join(append([]string{binary}, args...), " ")
	memory, err := getMemoryLimit()
	if err != nil {
		return Result{Status: "failed", Command: command, Error: "sandbox limits unavailable: " + err.Error()}
	}
	timeout, err := getTimeout(requested)
	if err != nil {
		return Result{Status: "failed", Command: command, Error: "sandbox limits unavailable: " + err.Error()}
	}
	disk, err := envBytes("GNO_SANDBOX_DISK", defaultDiskLimit)
	if err != nil || disk < 1024*1024 {
		return Result{Status: "failed", Command: command, Error: "sandbox disk limit unavailable or invalid"}
	}
	outputLimit, err := envBytes("GNO_SANDBOX_OUTPUT", defaultOutputLimit)
	if err != nil || outputLimit == 0 {
		return Result{Status: "failed", Command: command, Error: "sandbox output limit unavailable or invalid"}
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	backend := strings.ToLower(strings.TrimSpace(os.Getenv("GNO_SANDBOX_BACKEND")))
	if backend == "" {
		backend = "bwrap"
	}
	if backend != "bwrap" && backend != "podman" {
		return Result{Status: "failed", Command: command, Error: "unsupported sandbox backend: " + backend + " (use bwrap or podman)"}
	}

	if _, err := exec.LookPath("bwrap"); backend == "bwrap" && err != nil {
		return Result{Status: "failed", Command: command, Error: "sandbox unavailable: bwrap is not installed"}
	}
	if _, err := exec.LookPath("podman"); backend == "podman" && err != nil {
		return Result{Status: "failed", Command: command, Error: "sandbox unavailable: podman is not installed"}
	}

	if err := filepathAbsWorkDir(workDir); err != nil {
		return Result{Status: "failed", Command: command, Error: "sandbox workdir unavailable: " + err.Error()}
	}

	bwrapRoot, err := os.MkdirTemp("", "nubia-gno-sandbox-")
	if err != nil {
		return Result{Status: "failed", Command: command, Error: "cannot create ephemeral sandbox: " + err.Error()}
	}
	defer os.RemoveAll(bwrapRoot)
	cacheDir := filepath.Join(bwrapRoot, "cache")
	homeDir := filepath.Join(bwrapRoot, "home")
	goCache := filepath.Join(bwrapRoot, "gocache")
	for _, dir := range []string{cacheDir, homeDir, goCache} {
		if err := os.Mkdir(dir, 0o700); err != nil {
			return Result{Status: "failed", Command: command, Error: "cannot initialize sandbox storage: " + err.Error()}
		}
	}

	var cmd *exec.Cmd
	if backend == "podman" {
		image := strings.TrimSpace(os.Getenv("GNO_SANDBOX_IMAGE"))
		if image == "" {
			image = "localhost/nubia-gno:develop"
		}
		if err := os.Chmod(workDir, 0o777); err != nil {
			return Result{Status: "failed", Command: command, Error: "cannot prepare per-run podman workspace: " + err.Error()}
		}
		podArgs := []string{"run", "--rm", "--network", "none", "--userns", "keep-id", "--read-only", "--memory", strconv.FormatUint(memory, 10), "--pids-limit", strconv.Itoa(defaultProcessLimit), "--tmpfs", "/tmp:size=" + strconv.FormatUint(disk, 10), "--tmpfs", "/cache:size=" + strconv.FormatUint(disk, 10), "--tmpfs", "/home:size=" + strconv.FormatUint(disk, 10), "-v", workDir + ":/workspace:rw,Z", "-w", "/workspace", "--env", "GNOROOT=/gnoroot", "--env", "HOME=/home", "--env", "GOCACHE=/cache/go", "--env", "GOMODCACHE=/cache/mod", "--env", "PATH=/sandbox-tools/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", image, "/sandbox-tools/bin/gno"}
		podArgs = append(podArgs, args...)
		cmd = exec.CommandContext(ctx, "podman", podArgs...)
	} else {
		gnoroot := strings.TrimSpace(os.Getenv("GNOROOT"))
		if gnoroot == "" {
			gnoroot = "/home/izik/gno"
		}
		goroot := strings.TrimSpace(os.Getenv("GOROOT"))
		if goroot == "" {
			goroot = strings.TrimSpace(os.Getenv("GO_GOROOT"))
		}
		if goroot == "" {
			goroot = "/usr/lib/golang"
		}
		if _, err := os.Stat(binary); err != nil {
			return Result{Status: "failed", Command: command, Error: "gno binary unavailable: " + err.Error()}
		}
		if _, err := os.Stat(gnoroot); err != nil {
			return Result{Status: "failed", Command: command, Error: "GNOROOT unavailable: " + err.Error()}
		}
		if _, err := os.Stat(goroot); err != nil {
			return Result{Status: "failed", Command: command, Error: "Go GOROOT unavailable: " + err.Error()}
		}
		goBinary := filepath.Join(goroot, "bin", "go")
		if _, err := os.Stat(goBinary); err != nil {
			return Result{Status: "failed", Command: command, Error: "Go toolchain unavailable: " + err.Error()}
		}
		bargs := []string{"--unshare-net", "--unshare-pid", "--unshare-ipc", "--unshare-uts", "--die-with-parent", "--new-session", "--chdir", "/workspace", "--clearenv", "--setenv", "PATH", "/sandbox-tools/bin:/sandbox-tools/go/bin:/usr/bin:/bin", "--setenv", "GNOROOT", "/gnoroot", "--setenv", "HOME", "/home", "--setenv", "GOCACHE", "/cache/gocache", "--setenv", "GOMODCACHE", "/cache/mod", "--setenv", "GOROOT", "/goroot", "--dir", "/sandbox-tools/bin", "--dir", "/sandbox-tools/go", "--dir", "/workspace", "--dir", "/gnoroot", "--dir", "/goroot", "--dir", "/cache", "--dir", "/home", "--tmpfs", "/tmp:size=" + strconv.FormatUint(disk, 10), "--tmpfs", "/cache:size=" + strconv.FormatUint(disk, 10), "--tmpfs", "/home:size=" + strconv.FormatUint(disk, 10), "--ro-bind", gnoroot, "/gnoroot", "--ro-bind", goroot, "/goroot", "--ro-bind", binary, "/sandbox-tools/bin/gno", "--ro-bind", goBinary, "/sandbox-tools/go/bin/go", "--ro-bind", workDir, "/workspace", "--ro-bind", "/lib", "/lib", "--ro-bind", "/lib64", "/lib64", "--proc", "/proc", "--dev", "/dev"}
		bargs = append(bargs, "/sandbox-tools/bin/gno")
		bargs = append(bargs, args...)
		cmd = exec.CommandContext(ctx, "bwrap", bargs...)
	}

	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true, Noctty: true}
	stdout, stderr := &limitedBuffer{limit: outputLimit}, &limitedBuffer{limit: outputLimit}
	cmd.Stdout, cmd.Stderr = stdout, stderr

	if err := cmd.Start(); err != nil {
		killProcessGroup(cmd)
		return Result{Status: "failed", Command: command, Error: "cannot start sandbox: " + err.Error()}
	}

	cgroupDir := ""
	if backend == "bwrap" {
		cgroupDir, err = createCgroup(memory, defaultProcessLimit)
		if err != nil {
			killProcessGroup(cmd)
			return Result{Status: "failed", Command: command, Error: "sandbox limits unavailable: " + err.Error()}
		}
		defer os.Remove(cgroupDir)
		if err := cgroupAdd(cgroupDir, cmd.Process.Pid); err != nil {
			killProcessGroup(cmd)
			return Result{Status: "failed", Command: command, Error: "cannot enforce sandbox memory/process limits: " + err.Error()}
		}
	}

	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	var runErr error
	select {
	case runErr = <-done:
	case <-ctx.Done():
		killProcessGroup(cmd)
		<-done
		return Result{Status: "failed", Command: command, Output: trimCombined(stdout.String(), stderr.String(), outputLimit), Error: "command timed out"}
	}
	text := trimCombined(stdout.String(), stderr.String(), outputLimit)
	if runErr != nil {
		return Result{Status: "failed", Command: command, Output: text, Error: runErr.Error()}
	}
	if stdout.limitReached || stderr.limitReached {
		return Result{Status: "failed", Command: command, Output: text, Error: "sandbox output limit exceeded"}
	}
	return Result{Status: "passed", Command: command, Output: text}
}

func HealthCheck(ctx context.Context) Result {
	dir, err := os.MkdirTemp("", "nubia-gno-health-")
	if err != nil {
		return Result{Status: "failed", Error: "cannot create health-check workspace: " + err.Error()}
	}
	defer os.RemoveAll(dir)
	if err := os.WriteFile(filepath.Join(dir, "gnomod.toml"), []byte("module = \"gno.land/r/nubia/health\"\ngno = \"0.9\"\n"), 0o600); err != nil {
		return Result{Status: "failed", Error: err.Error()}
	}
	if err := os.WriteFile(filepath.Join(dir, "realm.gno"), []byte("package health\nfunc Add(a int, b int) int { return a+b }\n"), 0o600); err != nil {
		return Result{Status: "failed", Error: err.Error()}
	}
	binary, err := resolveGnoBinary()
	if err != nil || binary == "" {
		return Result{Status: "failed", Error: "health check: gno binary missing"}
	}
	version := runSandboxed(ctx, 10*time.Second, dir, binary, "version")
	if version.Status != "passed" {
		return version
	}
	compiled := runSandboxed(ctx, 10*time.Second, dir, binary, "test", "-run", "^$", ".")
	if compiled.Status != "passed" {
		return compiled
	}
	return Result{Status: "passed", Command: "gno version; gno test -run '^$' .", Output: "gno binary, GNOROOT, Go toolchain, standard libraries, and sandbox limits are healthy"}
}

func filepathAbsWorkDir(dir string) error { _, err := filepath.Abs(dir); return err }

func trimCombined(stdout, stderr string, limit uint64) string {
	b := strings.TrimSpace(stdout + stderr)
	if uint64(len(b)) > limit {
		b = b[:limit] + "\n[output truncated]"
	}
	return b
}

var _ io.Writer = (*limitedBuffer)(nil)

type limitedBuffer struct {
	bytes.Buffer
	limit        uint64
	limitReached bool
}

func (b *limitedBuffer) Write(p []byte) (int, error) {
	remaining := int(b.limit) - b.Len()
	if remaining <= 0 {
		b.limitReached = true
		return len(p), nil
	}
	if len(p) > remaining {
		b.limitReached = true
		p = p[:remaining]
	}
	return b.Buffer.Write(p)
}
