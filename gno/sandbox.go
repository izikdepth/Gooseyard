package gno

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

const (
	defaultMemoryLimit  = 256 * 1024 * 1024
	minMemoryLimit      = 64 * 1024 * 1024
	defaultTimeout      = 30 * time.Second
	maxTimeout          = 60 * time.Second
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
	if ms < 5000 || ms > int64(maxTimeout/time.Millisecond) {
		return 0, fmt.Errorf("sandbox timeout must be between 5000 and %d ms", maxTimeout/time.Millisecond)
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

const cgroupMount = "/sys/fs/cgroup"

var (
	delegatedRootMu    sync.Mutex
	delegatedRoot      string
	sandboxSemMu       sync.Mutex
	sandboxSemLimit    int
	sandboxSem         chan struct{}
	rlimitFallbackOnce sync.Once
	gnoRootCacheMu     sync.Mutex
	gnoRootCache       = make(map[string]string)
	goRootCacheMu      sync.Mutex
	goRootCache        = make(map[string]string)
	modCacheMu         sync.Mutex
	modCacheDirsCache  = make(map[string][]string)
)

func isContainerized() bool {
	return detectContainerized(os.Stat, os.ReadFile, os.Getenv)
}

func detectContainerized(
	statFn func(string) (os.FileInfo, error),
	readFileFn func(string) ([]byte, error),
	getenvFn func(string) string,
) bool {
	if strings.TrimSpace(getenvFn("GOOSEYARD_CONTAINER")) == "1" {
		return true
	}
	for _, envName := range []string{"RAILWAY_ENVIRONMENT", "RAILWAY_SERVICE_ID", "RAILWAY_PROJECT_ID", "container"} {
		if strings.TrimSpace(getenvFn(envName)) != "" {
			return true
		}
	}
	for _, marker := range []string{"/.dockerenv", "/run/.containerenv"} {
		if _, err := statFn(marker); err == nil {
			return true
		}
	}
	if cgData, err := readFileFn("/proc/self/cgroup"); err == nil {
		if cgPath, parseErr := parseCgroupV2Path(string(cgData)); parseErr == nil && filepath.Clean(cgPath) == "/" {
			if comm, commErr := readFileFn("/proc/1/comm"); commErr == nil {
				pid1 := strings.TrimSpace(string(comm))
				if pid1 != "" && pid1 != "systemd" && pid1 != "init" {
					return true
				}
			}
		}
	}
	return false
}

func wrapCommandWithRlimits(ctx context.Context, originalArgs []string, timeout time.Duration, disk uint64) *exec.Cmd {
	cpuSeconds := int(timeout.Seconds()) + 5
	if cpuSeconds < 10 {
		cpuSeconds = 10
	}
	fsizeBlocks := disk / 512
	if fsizeBlocks < 2048 {
		fsizeBlocks = 2048
	}
	rlimitScript := `ulimit -c 0 && ulimit -t "$1" && ulimit -f "$2" && shift 2 && exec "$@"`
	helperArgs := []string{"/bin/sh", "-c", rlimitScript, "gooseyard-rlimit", strconv.Itoa(cpuSeconds), strconv.FormatUint(fsizeBlocks, 10)}
	helperArgs = append(helperArgs, originalArgs...)
	return exec.CommandContext(ctx, helperArgs[0], helperArgs[1:]...)
}

func maxConcurrentSandboxes() int {
	if s := strings.TrimSpace(os.Getenv("GNO_SANDBOX_MAX_CONCURRENT")); s != "" {
		if n, err := strconv.Atoi(s); err == nil && n >= 1 {
			return n
		}
	}
	n := runtime.NumCPU() * 2
	if n < 2 {
		n = 2
	}
	if n > 16 {
		n = 16
	}
	return n
}

func acquireSandboxSlot(ctx context.Context) (func(), error) {
	limit := maxConcurrentSandboxes()
	sandboxSemMu.Lock()
	if sandboxSem == nil || sandboxSemLimit != limit {
		sandboxSemLimit = limit
		sandboxSem = make(chan struct{}, limit)
	}
	sem := sandboxSem
	sandboxSemMu.Unlock()

	select {
	case sem <- struct{}{}:
		return func() { <-sem }, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func parseCgroupV2Path(data string) (string, error) {
	for _, line := range strings.Split(strings.TrimSuffix(data, "\n"), "\n") {
		parts := strings.SplitN(line, ":", 3)
		if len(parts) == 3 && strings.TrimSpace(parts[0]) == "0" && parts[1] == "" {
			path := strings.TrimSpace(parts[2])
			if path == "" {
				return "", fmt.Errorf("cgroup v2 line 0:: has an empty path")
			}
			return path, nil
		}
	}
	return "", fmt.Errorf("cgroup v2 delegation unavailable: missing 0:: line in /proc/self/cgroup")
}

func readCgroupV2Path(procFile string) (string, error) {
	data, err := os.ReadFile(procFile)
	if err != nil {
		return "", fmt.Errorf("cannot read %s: %w", procFile, err)
	}
	return parseCgroupV2Path(string(data))
}

func currentCgroupDir() (string, error) {
	rel, err := readCgroupV2Path("/proc/self/cgroup")
	if err != nil {
		return "", err
	}
	if _, err := os.Stat(filepath.Join(cgroupMount, "cgroup.controllers")); err != nil {
		return "", fmt.Errorf("cgroup v2 unavailable at %s: %w", cgroupMount, err)
	}
	clean := filepath.Clean(rel)
	if clean == "." || clean == "/" {
		return cgroupMount, nil
	}
	return filepath.Join(cgroupMount, strings.TrimPrefix(clean, "/")), nil
}

func sharedCgroupPath(path string) bool {
	clean := filepath.ToSlash(filepath.Clean(path))
	base := strings.ToLower(filepath.Base(clean))
	if strings.HasSuffix(base, ".scope") && (strings.HasPrefix(base, "run-p") || strings.Contains(base, "gooseyard")) {
		return false
	}
	for _, part := range []string{"/user.slice", "/session.slice", "/app.slice", "/init.scope", "/user@", "/session-"} {
		if strings.Contains(clean, part) {
			return true
		}
	}
	if base == "cgroup" {
		return true
	}
	if strings.HasSuffix(base, ".scope") {
		return !strings.Contains(base, "gooseyard") && !strings.HasPrefix(base, "run-p")
	}
	return false
}

func delegatedCgroupRoot() (string, error) {
	current, err := currentCgroupDir()
	if err != nil {
		return "", err
	}
	configured := strings.TrimSpace(os.Getenv("GOOSEYARD_CGROUP_ROOT"))
	if configured == "" {
		configured = strings.TrimSpace(os.Getenv("GNO_CGROUP_ROOT"))
	}
	if configured != "" {
		var root string
		if configured == "." {
			root = current
		} else if filepath.IsAbs(configured) {
			if configured != cgroupMount && !strings.HasPrefix(filepath.Clean(configured)+string(os.PathSeparator), filepath.Clean(cgroupMount)+string(os.PathSeparator)) {
				return "", fmt.Errorf("GOOSEYARD_CGROUP_ROOT must be inside %s", cgroupMount)
			}
			root = filepath.Clean(configured)
		} else {
			root = filepath.Join(current, configured)
		}
		if root == cgroupMount || sharedCgroupPath(root) {
			return "", fmt.Errorf("refusing to reorganize shared cgroup %s; use a dedicated Gooseyard systemd service cgroup", root)
		}
		return root, nil
	}

	base := strings.ToLower(filepath.Base(current))
	if strings.HasSuffix(base, ".service") && strings.Contains(base, "gooseyard") {
		return current, nil
	}
	if strings.HasSuffix(base, ".scope") && (strings.HasPrefix(base, "run-p") || strings.Contains(base, "gooseyard")) {
		return current, nil
	}
	return "", fmt.Errorf("cgroup delegation unavailable: process is in shared/session cgroup %s; run Gooseyard in a dedicated systemd scope/service with Delegate=yes", current)
}

func ensureCgroupLayout() (string, error) {
	delegatedRootMu.Lock()
	defer delegatedRootMu.Unlock()
	var root string
	var err error
	if delegatedRoot != "" {
		root = delegatedRoot
	} else {
		root, err = delegatedCgroupRoot()
	}
	if err != nil {
		return "", err
	}
	if info, err := os.Stat(root); err != nil {
		return "", fmt.Errorf("delegated Gooseyard cgroup %s is unavailable: %w", root, err)
	} else if !info.IsDir() {
		return "", fmt.Errorf("delegated Gooseyard cgroup %s is not a directory", root)
	}

	procs, err := os.ReadFile(filepath.Join(root, "cgroup.procs"))
	if err != nil {
		return "", fmt.Errorf("cannot verify delegated parent cgroup %s has no internal processes: %w", root, err)
	}
	parentPIDs := make([]int, 0)
	for _, field := range strings.Fields(string(procs)) {
		pid, parseErr := strconv.Atoi(field)
		if parseErr != nil {
			return "", fmt.Errorf("cannot parse delegated cgroup process list in %s: invalid pid %q", root, field)
		}
		parentPIDs = append(parentPIDs, pid)
	}

	available, err := os.ReadFile(filepath.Join(root, "cgroup.controllers"))
	if err != nil {
		return "", fmt.Errorf("cannot verify controllers on delegated cgroup %s: %w", root, err)
	}
	controllers := map[string]bool{}
	for _, name := range strings.Fields(string(available)) {
		controllers[name] = true
	}
	for _, required := range []string{"memory", "pids"} {
		if !controllers[required] {
			return "", fmt.Errorf("required cgroup controller %q is missing from delegated subtree %s", required, root)
		}
	}

	supervisor := filepath.Join(root, "supervisor")
	if err := os.Mkdir(supervisor, 0o700); err != nil && !os.IsExist(err) {
		return "", fmt.Errorf("cannot create delegated supervisor cgroup %s: %w", supervisor, err)
	}
	currentDir, err := currentCgroupDir()
	if err != nil {
		return "", err
	}
	if filepath.Clean(currentDir) != filepath.Clean(supervisor) {
		for _, pid := range parentPIDs {
			if err := cgroupAdd(supervisor, pid); err != nil {
				return "", fmt.Errorf("cannot move server process %d into supervisor cgroup %s (no internal processes): %w", pid, supervisor, err)
			}
		}
	}
	remaining, err := os.ReadFile(filepath.Join(root, "cgroup.procs"))
	if err != nil {
		return "", fmt.Errorf("cannot verify no internal processes remain in delegated parent %s: %w", root, err)
	}
	if len(strings.TrimSpace(string(remaining))) != 0 {
		return "", fmt.Errorf("no internal processes rule: processes remain in delegated parent %s; move all server processes to %s", root, supervisor)
	}

	for _, controller := range []string{"memory", "pids"} {
		if err := os.WriteFile(filepath.Join(root, "cgroup.subtree_control"), []byte("+"+controller), 0o600); err != nil {
			return "", fmt.Errorf("cannot enable cgroup controller %q on delegated parent %s: %w", controller, root, err)
		}
	}
	enabled, err := os.ReadFile(filepath.Join(root, "cgroup.subtree_control"))
	if err != nil {
		return "", fmt.Errorf("cannot verify cgroup.subtree_control on %s: %w", root, err)
	}
	enabledFields := map[string]bool{}
	for _, name := range strings.Fields(string(enabled)) {
		enabledFields[strings.TrimPrefix(name, "+")] = true
	}
	for _, required := range []string{"memory", "pids"} {
		if !enabledFields[required] {
			return "", fmt.Errorf("required cgroup controller %q could not be enabled on delegated parent %s", required, root)
		}
	}
	delegatedRoot = root
	return root, nil
}

func createCgroup(memory uint64, pids int) (string, error) {
	root, err := ensureCgroupLayout()
	if err != nil {
		return "", err
	}
	name := fmt.Sprintf("gooseyard-gno-%d-%d", os.Getpid(), time.Now().UnixNano())
	dir := filepath.Join(root, name)
	if err := os.Mkdir(dir, 0o700); err != nil {
		return "", fmt.Errorf("cannot create run cgroup sibling %s: %w", dir, err)
	}
	cleanup := func() { _ = os.Remove(dir) }
	if err := os.WriteFile(filepath.Join(dir, "memory.max"), []byte(strconv.FormatUint(memory, 10)), 0o600); err != nil {
		cleanup()
		return "", fmt.Errorf("cannot set cgroup memory.max: %w", err)
	}
	// Best-effort swap disable so 128 MiB memory limits do not thrash swap under load.
	_ = os.WriteFile(filepath.Join(dir, "memory.swap.max"), []byte("0"), 0o600)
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

func killCgroup(dir string) {
	if dir == "" {
		return
	}
	killFile := filepath.Join(dir, "cgroup.kill")
	if err := os.WriteFile(killFile, []byte("1"), 0o600); err == nil {
		return
	}
	entries, _ := filepath.Glob(filepath.Join(dir, "*"))
	for _, child := range entries {
		if info, err := os.Stat(child); err == nil && info.IsDir() {
			killCgroup(child)
		}
	}
	data, err := os.ReadFile(filepath.Join(dir, "cgroup.procs"))
	if err != nil {
		return
	}
	for _, field := range strings.Fields(string(data)) {
		pid, err := strconv.Atoi(field)
		if err == nil {
			_ = syscall.Kill(pid, syscall.SIGKILL)
		}
	}
}

func cleanupCgroup(dir string) {
	killCgroup(dir)
	for i := 0; i < 40; i++ {
		data, err := os.ReadFile(filepath.Join(dir, "cgroup.procs"))
		if err != nil || len(strings.TrimSpace(string(data))) == 0 {
			break
		}
		if i == 15 {
			killCgroup(dir)
		}
		time.Sleep(10 * time.Millisecond)
	}
	_ = os.Remove(dir)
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
	releaseSlot, slotErr := acquireSandboxSlot(ctx)
	if slotErr != nil {
		return Result{Status: "failed", Command: command, Error: "sandbox queue cancelled: " + slotErr.Error()}
	}
	defer releaseSlot()
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	backend := strings.ToLower(strings.TrimSpace(os.Getenv("GNO_SANDBOX_BACKEND")))
	if backend == "" {
		backend = "bwrap"
	}
	if backend != "bwrap" && backend != "podman" && backend != "rlimit" {
		return Result{Status: "failed", Command: command, Error: "unsupported sandbox backend: " + backend + " (use bwrap, podman, or rlimit)"}
	}
	if backend == "rlimit" && (!isContainerized() || strings.TrimSpace(os.Getenv("GOOSEYARD_REQUIRE_BWRAP")) == "1") {
		return Result{Status: "failed", Command: command, Error: "rlimit-only sandbox backend is only permitted inside an unprivileged container runtime"}
	}

	if _, err := exec.LookPath("bwrap"); backend == "bwrap" && err != nil {
		if isContainerized() && strings.TrimSpace(os.Getenv("GOOSEYARD_REQUIRE_BWRAP")) != "1" {
			backend = "rlimit"
		} else {
			return Result{Status: "failed", Command: command, Error: "sandbox unavailable: bwrap is not installed"}
		}
	}
	if _, err := exec.LookPath("podman"); backend == "podman" && err != nil {
		return Result{Status: "failed", Command: command, Error: "sandbox unavailable: podman is not installed"}
	}

	if err := filepathAbsWorkDir(workDir); err != nil {
		return Result{Status: "failed", Command: command, Error: "sandbox workdir unavailable: " + err.Error()}
	}

	bwrapRoot, err := os.MkdirTemp("", "gooseyard-gno-sandbox-")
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
	goMemLimit := strconv.FormatUint((memory * 9) / 10, 10)
	var cmd *exec.Cmd
	var cidFile string
	if backend == "rlimit" {
		directCmd, prepErr := buildContainerDirectCommand(ctx, workDir, bwrapRoot, binary, args, timeout, memory, disk)
		if prepErr != nil {
			return Result{Status: "failed", Command: command, Error: prepErr.Error()}
		}
		cmd = directCmd
	} else if backend == "podman" {
		gnoHomeDir, err := prepareSandboxGnoHome(bwrapRoot)
		if err != nil {
			return Result{Status: "failed", Command: command, Error: "cannot initialize vendored Cosmic Bull modcache: " + err.Error()}
		}
		image := strings.TrimSpace(os.Getenv("GNO_SANDBOX_IMAGE"))
		if image == "" {
			image = "localhost/gooseyard-gno:develop"
		}
		if err := os.Chmod(workDir, 0o777); err != nil {
			return Result{Status: "failed", Command: command, Error: "cannot prepare per-run podman workspace: " + err.Error()}
		}
		cidFile = filepath.Join(bwrapRoot, "container.cid")
		podArgs := []string{"run", "--rm", "--cidfile", cidFile, "--network", "none", "--userns", "keep-id", "--read-only", "--memory", strconv.FormatUint(memory, 10), "--memory-swap", strconv.FormatUint(memory, 10), "--pids-limit", strconv.Itoa(defaultProcessLimit), "--tmpfs", "/tmp:size=" + strconv.FormatUint(disk, 10), "--tmpfs", "/cache:size=" + strconv.FormatUint(disk, 10), "--tmpfs", "/home:size=" + strconv.FormatUint(disk, 10), "-v", workDir + ":/workspace:rw,Z"}
		if gnoHomeDir != "" {
			podArgs = append(podArgs, "-v", gnoHomeDir+":/gnohome:rw,Z", "--env", "GNOHOME=/gnohome")
		}
		podArgs = append(podArgs, "-w", "/workspace", "--env", "GNOROOT=/gnoroot", "--env", "HOME=/home", "--env", "GOCACHE=/cache/go", "--env", "GOMODCACHE=/cache/mod", "--env", "GOMEMLIMIT="+goMemLimit, "--env", "PATH=/sandbox-tools/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", image, "/sandbox-tools/bin/gno")
		podArgs = append(podArgs, args...)
		cmd = exec.CommandContext(ctx, "podman", podArgs...)
	} else {
		gnoroot := resolveGnoRoot(binary)
		goroot := resolveGoRoot()
		if _, err := os.Stat(binary); err != nil {
			return Result{Status: "failed", Command: command, Error: "gno binary unavailable: " + err.Error()}
		}
		if gnoroot == "" {
			return Result{Status: "failed", Command: command, Error: "GNOROOT unavailable: set GNOROOT to the gno source directory containing gnovm/stdlibs"}
		}
		if _, err := os.Stat(gnoroot); err != nil {
			return Result{Status: "failed", Command: command, Error: "GNOROOT unavailable: " + err.Error()}
		}
		if goroot == "" {
			return Result{Status: "failed", Command: command, Error: "Go GOROOT unavailable: set GOROOT to the Go toolchain root"}
		}
		if _, err := os.Stat(goroot); err != nil {
			return Result{Status: "failed", Command: command, Error: "Go GOROOT unavailable: " + err.Error()}
		}
		goBinary := filepath.Join(goroot, "bin", "go")
		if _, err := os.Stat(goBinary); err != nil {
			return Result{Status: "failed", Command: command, Error: "Go toolchain unavailable: " + err.Error()}
		}
		bargs := []string{"--unshare-net", "--unshare-pid", "--unshare-ipc", "--unshare-uts", "--die-with-parent", "--new-session", "--chdir", "/workspace", "--clearenv", "--setenv", "PATH", "/sandbox-tools/bin:/sandbox-tools/go/bin:/usr/bin:/bin", "--setenv", "GNOROOT", "/gnoroot", "--setenv", "HOME", "/home", "--setenv", "GOCACHE", "/cache/gocache", "--setenv", "GOMODCACHE", "/cache/mod", "--setenv", "GOROOT", "/goroot", "--setenv", "GOMEMLIMIT", goMemLimit, "--dir", "/sandbox-tools/bin", "--dir", "/sandbox-tools/go", "--dir", "/workspace", "--dir", "/gnoroot", "--dir", "/goroot", "--dir", "/cache", "--dir", "/home", "--tmpfs", "/tmp:size=" + strconv.FormatUint(disk, 10), "--tmpfs", "/cache:size=" + strconv.FormatUint(disk, 10), "--tmpfs", "/home:size=" + strconv.FormatUint(disk, 10), "--dir", "/home/.config"}
		modCaches := resolveModCacheDirs()
		var roCacheSrc string
		if len(modCaches) == 1 {
			roCacheSrc = modCaches[0]
		} else if len(modCaches) > 1 {
			if merged, mErr := sharedMergedModCache(modCaches); mErr == nil && merged != "" {
				roCacheSrc = merged
			}
		}
		if roCacheSrc != "" {
			gnoLandSrc := filepath.Join(roCacheSrc, "gno.land")
			markersSrc := filepath.Join(roCacheSrc, ".markers")
			if gInfo, gErr := os.Stat(gnoLandSrc); gErr == nil && gInfo.IsDir() {
				if mInfo, mErr := os.Stat(markersSrc); mErr == nil && mInfo.IsDir() {
					// Zero-copy read-only bind of the shared module cache inside a
					// writable tmpfs /gnohome so gno can still create pkg/mod/.lock.
					bargs = append(bargs,
						"--dir", "/gnohome",
						"--tmpfs", "/gnohome:size=8388608",
						"--dir", "/gnohome/pkg/mod/gno.land",
						"--dir", "/gnohome/pkg/mod/.markers",
						"--ro-bind", gnoLandSrc, "/gnohome/pkg/mod/gno.land",
						"--ro-bind", markersSrc, "/gnohome/pkg/mod/.markers",
						"--symlink", "/gnohome", "/home/.config/gno",
						"--setenv", "GNOHOME", "/gnohome",
					)
				}
			}
		}
		if len(modCaches) > 0 && !strings.Contains(strings.Join(bargs, " "), "GNOHOME") {
			gnoHomeDir, prepErr := prepareSandboxGnoHome(bwrapRoot)
			if prepErr != nil {
				return Result{Status: "failed", Command: command, Error: "cannot initialize shared package modcache: " + prepErr.Error()}
			}
			if gnoHomeDir != "" {
				bargs = append(bargs, "--dir", "/gnohome", "--bind", gnoHomeDir, "/gnohome", "--symlink", "/gnohome", "/home/.config/gno", "--setenv", "GNOHOME", "/gnohome")
			}
		}
		bargs = append(bargs, "--ro-bind", gnoroot, "/gnoroot", "--ro-bind", goroot, "/goroot", "--ro-bind", binary, "/sandbox-tools/bin/gno", "--ro-bind", goBinary, "/sandbox-tools/go/bin/go", "--ro-bind", workDir, "/workspace")
		for _, sysDir := range []string{"/lib", "/lib64", "/usr/lib", "/usr/lib64"} {
			if info, err := os.Stat(sysDir); err == nil && info.IsDir() {
				bargs = append(bargs, "--ro-bind", sysDir, sysDir)
			}
		}
		bargs = append(bargs, "--proc", "/proc", "--dev", "/dev", "/sandbox-tools/bin/gno")
		bargs = append(bargs, args...)
		cmd = exec.CommandContext(ctx, "bwrap", bargs...)
	}
	if cidFile != "" {
		defer func() {
			if raw, readErr := os.ReadFile(cidFile); readErr == nil {
				if cid := strings.TrimSpace(string(raw)); cid != "" {
					rmCtx, rmCancel := context.WithTimeout(context.Background(), 5*time.Second)
					defer rmCancel()
					_ = exec.CommandContext(rmCtx, "podman", "rm", "-f", cid).Run()
				}
			}
		}()
	}

	res := executeSandboxProcess(ctx, cmd, command, memory, timeout, disk, outputLimit)
	if backend == "bwrap" && res.Status == "failed" && isContainerized() && strings.TrimSpace(os.Getenv("GOOSEYARD_REQUIRE_BWRAP")) != "1" && isBwrapNamespaceError(res) {
		rlimitFallbackOnce.Do(func() {
			fmt.Fprintf(os.Stderr, "gooseyard: bwrap user namespaces unavailable in container; using rlimit sandbox isolation\n")
		})
		if directCmd, prepErr := buildContainerDirectCommand(ctx, workDir, bwrapRoot, binary, args, timeout, memory, disk); prepErr == nil {
			return executeSandboxProcess(ctx, directCmd, command, memory, timeout, disk, outputLimit)
		}
	}
	return res
}

func isBwrapNamespaceError(res Result) bool {
	combined := strings.ToLower(res.Error + "\n" + res.Output)
	return strings.Contains(combined, "bwrap:") && (strings.Contains(combined, "operation not permitted") ||
		strings.Contains(combined, "permission denied") ||
		strings.Contains(combined, "creating new namespace failed") ||
		strings.Contains(combined, "setting up uid map") ||
		strings.Contains(combined, "failed rtm_newaddr"))
}

func buildContainerDirectCommand(ctx context.Context, workDir, sandboxRoot, binary string, args []string, timeout time.Duration, memory, disk uint64) (*exec.Cmd, error) {
	gnoroot := resolveGnoRoot(binary)
	goroot := resolveGoRoot()
	if _, err := os.Stat(binary); err != nil {
		return nil, fmt.Errorf("gno binary unavailable: %w", err)
	}
	if gnoroot == "" {
		return nil, fmt.Errorf("GNOROOT unavailable: set GNOROOT to the gno source directory containing gnovm/stdlibs")
	}
	goMemLimit := strconv.FormatUint((memory*9)/10, 10)
	directArgs := append([]string{binary}, args...)
	cmd := wrapCommandWithRlimits(ctx, directArgs, timeout, disk)
	cmd.Dir = workDir
	homeDir := filepath.Join(sandboxRoot, "home")
	goCache := filepath.Join(sandboxRoot, "gocache")
	goModCache := filepath.Join(sandboxRoot, "gomodcache")
	for _, d := range []string{homeDir, goCache, goModCache} {
		_ = os.MkdirAll(d, 0o700)
	}
	pathVal := "/usr/local/bin:/usr/bin:/bin"
	if goroot != "" {
		pathVal = filepath.Join(goroot, "bin") + ":" + pathVal
	}
	env := []string{
		"PATH=" + pathVal,
		"GNOROOT=" + gnoroot,
		"HOME=" + homeDir,
		"GOCACHE=" + goCache,
		"GOMODCACHE=" + goModCache,
		"GOMEMLIMIT=" + goMemLimit,
	}
	if goroot != "" {
		env = append(env, "GOROOT="+goroot)
	}
	if gnoHome, err := prepareSandboxGnoHome(sandboxRoot); err == nil && gnoHome != "" {
		env = append(env, "GNOHOME="+gnoHome)
	}
	cmd.Env = env
	return cmd, nil
}

func executeSandboxProcess(ctx context.Context, cmd *exec.Cmd, command string, memory uint64, timeout time.Duration, disk, outputLimit uint64) Result {
	cgroupDir, err := createCgroup(memory, defaultProcessLimit)
	if err != nil {
		if !isContainerized() || strings.TrimSpace(os.Getenv("GOOSEYARD_REQUIRE_CGROUP")) == "1" {
			return Result{Status: "failed", Command: command, Error: "sandbox limits unavailable: " + err.Error()}
		}
		rlimitFallbackOnce.Do(func() {
			fmt.Fprintf(os.Stderr, "gooseyard: cgroup v2 delegation unavailable in container (%v); using POSIX rlimit + GOMEMLIMIT sandbox limits\n", err)
		})
		if cmd.Path != "/bin/sh" {
			wrapped := wrapCommandWithRlimits(ctx, append([]string(nil), cmd.Args...), timeout, disk)
			wrapped.Dir = cmd.Dir
			wrapped.Env = cmd.Env
			cmd = wrapped
		}
	} else {
		defer cleanupCgroup(cgroupDir)

		originalArgs := append([]string(nil), cmd.Args...)
		cgroupScript := `if ! printf '%s\n' "$$" > "$1/cgroup.procs"; then echo 'cannot place sandbox process in delegated cgroup' >&2; exit 125; fi; shift; exec "$@"`
		helperArgs := []string{"/bin/sh", "-c", cgroupScript, "gooseyard-cgroup", cgroupDir}
		helperArgs = append(helperArgs, originalArgs...)
		nextCmd := exec.CommandContext(ctx, helperArgs[0], helperArgs[1:]...)
		nextCmd.Dir = cmd.Dir
		nextCmd.Env = cmd.Env
		cmd = nextCmd
	}

	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	stdout, stderr := &limitedBuffer{limit: outputLimit}, &limitedBuffer{limit: outputLimit}
	cmd.Stdout, cmd.Stderr = stdout, stderr

	if err := cmd.Start(); err != nil {
		killProcessGroup(cmd)
		return Result{Status: "failed", Command: command, Error: "cannot start sandbox: " + err.Error()}
	}

	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	var runErr error
	select {
	case runErr = <-done:
	case <-ctx.Done():
		killCgroup(cgroupDir)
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
	dir, err := os.MkdirTemp("", "gooseyard-gno-health-")
	if err != nil {
		return Result{Status: "failed", Error: "cannot create health-check workspace: " + err.Error()}
	}
	defer os.RemoveAll(dir)
	if err := os.WriteFile(filepath.Join(dir, "gnomod.toml"), []byte("module = \"gno.land/r/gooseyard/health\"\ngno = \"0.9\"\n"), 0o600); err != nil {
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

func isValidGnoRoot(dir string) bool {
	if dir == "" {
		return false
	}
	info, err := os.Stat(filepath.Join(dir, "gnovm", "stdlibs"))
	return err == nil && info.IsDir()
}

func resolveGnoRoot(binary string) string {
	configured := strings.TrimSpace(os.Getenv("GNOROOT"))
	if configured != "" {
		return configured
	}
	cwd, _ := os.Getwd()
	cacheKey := binary + "|" + cwd
	gnoRootCacheMu.Lock()
	if cached, ok := gnoRootCache[cacheKey]; ok {
		gnoRootCacheMu.Unlock()
		return cached
	}
	gnoRootCacheMu.Unlock()

	var resolved string
	if binary != "" {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		out, err := exec.CommandContext(ctx, binary, "env").Output()
		cancel()
		if err == nil {
			for _, line := range strings.Split(string(out), "\n") {
				line = strings.TrimSpace(line)
				if strings.HasPrefix(line, "GNOROOT=") {
					val := strings.Trim(strings.TrimPrefix(line, "GNOROOT="), `"'`)
					if isValidGnoRoot(val) {
						resolved = val
						break
					}
				}
			}
		}
	}
	if resolved == "" {
		var candidates []string
		candidates = append(candidates, "/gnoroot", "/usr/local/gno", "/opt/gno")
		if home, err := os.UserHomeDir(); err == nil && home != "" {
			candidates = append(candidates,
				filepath.Join(home, "gno"),
				filepath.Join(home, "gno-src"),
			)
		}
		if cwd != "" {
			for dir := cwd; ; dir = filepath.Dir(dir) {
				candidates = append(candidates, filepath.Join(dir, "gno-root"), filepath.Join(dir, "gno"))
				parent := filepath.Dir(dir)
				if parent == dir {
					break
				}
			}
		}
		for _, candidate := range candidates {
			if isValidGnoRoot(candidate) {
				resolved = candidate
				break
			}
		}
	}
	gnoRootCacheMu.Lock()
	gnoRootCache[cacheKey] = resolved
	gnoRootCacheMu.Unlock()
	return resolved
}

func resolveGoRoot() string {
	envKey := os.Getenv("GOROOT") + "|" + os.Getenv("GO_GOROOT") + "|" + os.Getenv("PATH")
	goRootCacheMu.Lock()
	if cached, ok := goRootCache[envKey]; ok {
		goRootCacheMu.Unlock()
		return cached
	}
	goRootCacheMu.Unlock()

	var resolved string
	for _, envName := range []string{"GOROOT", "GO_GOROOT"} {
		if val := strings.TrimSpace(os.Getenv(envName)); val != "" {
			resolved = val
			break
		}
	}
	if resolved == "" {
		if goExe, err := exec.LookPath("go"); err == nil && goExe != "" {
			root := filepath.Dir(filepath.Dir(goExe))
			if info, statErr := os.Stat(filepath.Join(root, "bin", "go")); statErr == nil && !info.IsDir() {
				resolved = root
			}
		}
	}
	if resolved == "" {
		for _, candidate := range []string{"/usr/local/go", "/usr/lib/golang", "/sandbox-tools/go"} {
			if info, err := os.Stat(filepath.Join(candidate, "bin", "go")); err == nil && !info.IsDir() {
				resolved = candidate
				break
			}
		}
	}
	goRootCacheMu.Lock()
	goRootCache[envKey] = resolved
	goRootCacheMu.Unlock()
	return resolved
}

func resolveCosmicBullModCache() string {
	if configured := strings.TrimSpace(os.Getenv("GNO_MOD_CACHE")); configured != "" {
		if info, err := os.Stat(configured); err == nil && info.IsDir() {
			return configured
		}
		return ""
	}
	if cwd, err := os.Getwd(); err == nil {
		for dir := cwd; ; dir = filepath.Dir(dir) {
			candidate := filepath.Join(dir, "cosmicbull", "modcache")
			if info, statErr := os.Stat(candidate); statErr == nil && info.IsDir() {
				return candidate
			}
			parent := filepath.Dir(dir)
			if parent == dir {
				break
			}
		}
	}
	if exePath, err := os.Executable(); err == nil {
		for dir := filepath.Dir(exePath); ; dir = filepath.Dir(dir) {
			candidate := filepath.Join(dir, "cosmicbull", "modcache")
			if info, statErr := os.Stat(candidate); statErr == nil && info.IsDir() {
				return candidate
			}
			parent := filepath.Dir(dir)
			if parent == dir {
				break
			}
		}
	}
	return ""
}

// resolveModCacheDirs collects all existing Gno module cache directories
// (vendored Cosmic Bull cache, shared cache, and host GNOHOME/pkg/mod) in
// priority order without duplicates.
func resolveModCacheDirs() []string {
	cwd, _ := os.Getwd()
	envKey := os.Getenv("GNO_MOD_CACHE") + "|" + os.Getenv("GNO_SHARED_MOD_CACHE") + "|" +
		os.Getenv("GNOHOME") + "|" + os.Getenv("XDG_CONFIG_HOME") + "|" + os.Getenv("HOME") + "|" + cwd

	modCacheMu.Lock()
	if cached, ok := modCacheDirsCache[envKey]; ok {
		out := append([]string(nil), cached...)
		modCacheMu.Unlock()
		return out
	}
	modCacheMu.Unlock()

	var raw []string
	if cosmic := resolveCosmicBullModCache(); cosmic != "" {
		raw = append(raw, cosmic)
	}
	if shared := strings.TrimSpace(os.Getenv("GNO_SHARED_MOD_CACHE")); shared != "" {
		raw = append(raw, shared)
	}
	if gnoHome := strings.TrimSpace(os.Getenv("GNOHOME")); gnoHome != "" {
		raw = append(raw, filepath.Join(gnoHome, "pkg", "mod"))
	}
	if xdg := strings.TrimSpace(os.Getenv("XDG_CONFIG_HOME")); xdg != "" {
		raw = append(raw, filepath.Join(xdg, "gno", "pkg", "mod"))
	}
	if home, err := os.UserHomeDir(); err == nil && home != "" {
		raw = append(raw, filepath.Join(home, ".config", "gno", "pkg", "mod"))
	}
	raw = append(raw, "/gnocache/pkg/mod")

	seen := make(map[string]struct{}, len(raw))
	var dirs []string
	for _, candidate := range raw {
		abs, err := filepath.Abs(candidate)
		if err != nil {
			abs = filepath.Clean(candidate)
		}
		if _, ok := seen[abs]; ok {
			continue
		}
		if info, statErr := os.Stat(abs); statErr == nil && info.IsDir() {
			seen[abs] = struct{}{}
			dirs = append(dirs, abs)
		}
	}
	modCacheMu.Lock()
	modCacheDirsCache[envKey] = append([]string(nil), dirs...)
	modCacheMu.Unlock()
	return dirs
}

var (
	sharedMergedCacheMu sync.Mutex
	sharedMergedCaches  = make(map[string]string)
)

// sharedMergedModCache merges multiple module caches once per unique source set
// into a process-scoped directory so bwrap can bind it read-only cleanly without
// walking or hardlinking thousands of files on every build/test run.
func sharedMergedModCache(sources []string) (string, error) {
	if len(sources) == 0 {
		return "", nil
	}
	key := strings.Join(sources, "|")
	sharedMergedCacheMu.Lock()
	defer sharedMergedCacheMu.Unlock()
	if existing, ok := sharedMergedCaches[key]; ok {
		if info, err := os.Stat(existing); err == nil && info.IsDir() {
			return existing, nil
		}
		delete(sharedMergedCaches, key)
	}
	dir, err := os.MkdirTemp("", "gooseyard-shared-modcache-")
	if err != nil {
		return "", err
	}
	for _, src := range sources {
		if err := mergeDir(src, dir); err != nil {
			_ = os.RemoveAll(dir)
			return "", err
		}
	}
	sharedMergedCaches[key] = dir
	return dir, nil
}

// prepareSandboxGnoHome populates a per-run writable GNOHOME/pkg/mod tree from
// the vendored Cosmic Bull module cache and any host-cached shared packages using
// top-level symlinks into a shared merged cache (zero file copies per run),
// falling back to mergeDir if symlinks are unsupported.
func prepareSandboxGnoHome(sandboxRoot string) (string, error) {
	sources := resolveModCacheDirs()
	if len(sources) == 0 {
		return "", nil
	}
	sharedSrc := sources[0]
	if len(sources) > 1 {
		merged, err := sharedMergedModCache(sources)
		if err != nil {
			return "", err
		}
		if merged != "" {
			sharedSrc = merged
		}
	}

	gnoHome := filepath.Join(sandboxRoot, "gnohome")
	modDst := filepath.Join(gnoHome, "pkg", "mod")
	if err := os.MkdirAll(modDst, 0o755); err != nil {
		return "", err
	}
	entries, readErr := os.ReadDir(sharedSrc)
	if readErr == nil && len(entries) > 0 {
		allLinked := true
		for _, entry := range entries {
			srcEntry := filepath.Join(sharedSrc, entry.Name())
			dstEntry := filepath.Join(modDst, entry.Name())
			if err := os.Symlink(srcEntry, dstEntry); err != nil {
				allLinked = false
				break
			}
		}
		if allLinked {
			return gnoHome, nil
		}
	}
	for _, src := range sources {
		if err := mergeDir(src, modDst); err != nil {
			return "", err
		}
	}
	return gnoHome, nil
}

func mergeDir(src, dst string) error {
	return filepath.WalkDir(src, func(path string, entry fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		rel, err := filepath.Rel(src, path)
		if err != nil {
			return err
		}
		target := filepath.Join(dst, rel)
		if entry.Type()&os.ModeSymlink != 0 {
			return nil
		}
		if entry.IsDir() {
			return os.MkdirAll(target, 0o755)
		}
		if _, statErr := os.Stat(target); statErr == nil {
			// Keep higher-priority cache entry already populated.
			return nil
		}
		if linkErr := os.Link(path, target); linkErr == nil {
			return nil
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		return os.WriteFile(target, data, 0o644)
	})
}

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
