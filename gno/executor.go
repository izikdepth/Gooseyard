package gno

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

var safeName = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`)

type Result struct {
	Status  string `json:"status"`
	Command string `json:"command,omitempty"`
	Output  string `json:"output,omitempty"`
	Error   string `json:"error,omitempty"`
	URL     string `json:"url,omitempty"`
}

func validateName(name string) error {
	if !safeName.MatchString(strings.TrimSpace(name)) {
		return errors.New("name must contain only letters, numbers, underscores, or hyphens")
	}
	return nil
}

func writeSource(name, source string) (string, error) {
	if err := validateName(name); err != nil {
		return "", err
	}
	if strings.TrimSpace(source) == "" {
		return "", errors.New("source is required")
	}
	base := os.Getenv("GNO_WORKDIR")
	if base == "" {
		base = filepath.Join(os.TempDir(), "nubia-gno")
	}
	if err := os.MkdirAll(base, 0o700); err != nil {
		return "", err
	}
	// Unique directory per request so stale files from earlier runs
	// can never pollute this build or test.
	pkgDir := filepath.Join(base, name+"-"+strconv.FormatInt(time.Now().UnixNano(), 10))
	if err := os.MkdirAll(pkgDir, 0o700); err != nil {
		return "", err
	}
	moduleFile := "module = \"gno.land/r/nubia/" + name + "\"\ngno = \"" + DefaultGnoVersion + "\"\n"
	if err := os.WriteFile(filepath.Join(pkgDir, "gnomod.toml"), []byte(moduleFile), 0o600); err != nil {
		return "", err
	}
	if err := os.WriteFile(filepath.Join(pkgDir, "realm.gno"), []byte(source), 0o600); err != nil {
		return "", err
	}
	return pkgDir, nil
}

func runCommand(ctx context.Context, timeout time.Duration, dir string, name string, args ...string) Result {
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.Dir = dir
	output, err := cmd.CombinedOutput()
	command := strings.Join(append([]string{name}, args...), " ")
	text := strings.TrimSpace(string(output))
	if ctx.Err() != nil {
		return Result{Status: "failed", Command: command, Output: text, Error: "command timed out"}
	}
	if err != nil {
		return Result{Status: "failed", Command: command, Output: text, Error: err.Error()}
	}
	return Result{Status: "passed", Command: command, Output: text}
}

// DefaultGnoVersion matches the module version the generation API writes.
const DefaultGnoVersion = "0.9"

// resolveGnoBinary returns the configured or discovered gno executable.
func resolveGnoBinary() (string, error) {
	gnoBinary := strings.TrimSpace(os.Getenv("GNO_BINARY"))
	if gnoBinary == "" {
		path, err := exec.LookPath("gno")
		if err != nil {
			return "", nil //nolint:golint // callers report "unavailable"
		}
		return path, nil
	}
	if _, err := os.Stat(gnoBinary); err != nil {
		return "", nil
	}
	return gnoBinary, nil
}

// gnoBuildArgs returns the compile-only check. Modern gno CLI has no `build`
// subcommand; `gno test -run '^$'` compiles the package and runs no tests.
func gnoBuildArgs() []string { return []string{"test", "-run", "^$", "."} }

func Build(ctx context.Context, name, source string) Result {
	pkgDir, err := writeSource(name, source)
	if err != nil {
		return Result{Status: "failed", Error: err.Error()}
	}
	defer func() { _ = os.RemoveAll(pkgDir) }()
	gnoBinary, resolveErr := resolveGnoBinary()
	if resolveErr != nil || gnoBinary == "" {
		return Result{Status: "unavailable", Error: "gno executable is not installed or GNO_BINARY is not configured"}
	}
	return runCommand(ctx, 2*time.Minute, pkgDir, gnoBinary, gnoBuildArgs()...)
}

func Test(ctx context.Context, name, source string) Result {
	pkgDir, err := writeSource(name, source)
	if err != nil {
		return Result{Status: "failed", Error: err.Error()}
	}
	defer func() { _ = os.RemoveAll(pkgDir) }()
	gnoBinary, resolveErr := resolveGnoBinary()
	if resolveErr != nil || gnoBinary == "" {
		return Result{Status: "unavailable", Error: "gno executable is not installed or GNO_BINARY is not configured"}
	}
	return runCommand(ctx, 5*time.Minute, pkgDir, gnoBinary, "test", ".")
}

func Preview(ctx context.Context, name, source string) Result {
	pkgDir, err := writeSource(name, source)
	if err != nil {
		return Result{Status: "failed", Error: err.Error()}
	}
	gnodev := strings.TrimSpace(os.Getenv("GNODEV_BINARY"))
	if gnodev == "" {
		gnodev, err = exec.LookPath("gnodev")
		if err != nil {
			return Result{Status: "unavailable", Error: "gnodev executable is not installed or GNODEV_BINARY is not configured"}
		}
	}
	url := strings.TrimSpace(os.Getenv("GNODEV_URL"))
	if url == "" {
		url = "http://127.0.0.1:8888"
	}
	cmd := exec.CommandContext(ctx, gnodev, pkgDir)
	cmd.Dir = pkgDir
	if err := cmd.Start(); err != nil {
		return Result{Status: "failed", Error: fmt.Sprintf("start gnodev: %v", err)}
	}
	_ = cmd.Process.Release()
	return Result{Status: "started", Command: strings.Join(cmd.Args, " "), URL: url, Output: "preview process started"}
}

func writeFiles(name string, files []ProjectFile) (string, error) {
	if err := validateName(name); err != nil {
		return "", err
	}
	base := os.Getenv("GNO_WORKDIR")
	if base == "" {
		base = filepath.Join(os.TempDir(), "nubia-gno")
	}
	if err := os.MkdirAll(base, 0o700); err != nil {
		return "", err
	}
	// Unique directory per request so stale files from earlier runs
	// can never pollute this build or test.
	pkgDir := filepath.Join(base, name+"-"+strconv.FormatInt(time.Now().UnixNano(), 10))
	if err := os.MkdirAll(pkgDir, 0o700); err != nil {
		return "", err
	}
	hasModuleFile := false
	for _, file := range files {
		lower := strings.ToLower(file.Name)
		if lower == "gnomod.toml" || lower == "gno.mod" {
			hasModuleFile = true
			break
		}
	}
	if !hasModuleFile {
		moduleFile := "module = \"gno.land/r/nubia/" + name + "\"\ngno = \"" + DefaultGnoVersion + "\"\n"
		if err := os.WriteFile(filepath.Join(pkgDir, "gnomod.toml"), []byte(moduleFile), 0o600); err != nil {
			return "", err
		}
	}
	for _, file := range files {
		if file.Name == "" {
			return "", errors.New("file name is required")
		}
		cleanName := filepath.Clean(file.Name)
		if cleanName == "." || cleanName == ".." || filepath.IsAbs(cleanName) || strings.Contains(cleanName, string(filepath.Separator)+"..") {
			return "", errors.New("invalid project file name")
		}
		fullPath := filepath.Join(pkgDir, cleanName)
		if err := os.MkdirAll(filepath.Dir(fullPath), 0o700); err != nil {
			return "", err
		}
		if err := os.WriteFile(fullPath, []byte(file.Body), 0o600); err != nil {
			return "", err
		}
	}
	return pkgDir, nil
}

// ProjectFile represents one deployable source file.
type ProjectFile struct {
	Name string `json:"name"`
	Body string `json:"body"`
}

// TestFiles runs tests for the given project files.
func TestFiles(ctx context.Context, name string, files []ProjectFile) Result {
	pkgDir, err := writeFiles(name, files)
	if err != nil {
		return Result{Status: "failed", Error: err.Error()}
	}
	defer func() { _ = os.RemoveAll(pkgDir) }()
	gnoBinary, resolveErr := resolveGnoBinary()
	if resolveErr != nil || gnoBinary == "" {
		return Result{Status: "unavailable", Error: "gno executable is not installed or GNO_BINARY is not configured"}
	}
	return runCommand(ctx, 5*time.Minute, pkgDir, gnoBinary, "test", ".")
}

// BuildFiles validates and builds an exact set of project files.
func BuildFiles(ctx context.Context, name string, files []ProjectFile) Result {
	pkgDir, err := writeFiles(name, files)
	if err != nil {
		return Result{Status: "failed", Error: err.Error()}
	}
	defer func() { _ = os.RemoveAll(pkgDir) }()
	gnoBinary, resolveErr := resolveGnoBinary()
	if resolveErr != nil || gnoBinary == "" {
		return Result{Status: "unavailable", Error: "gno executable is not installed or GNO_BINARY is not configured"}
	}
	return runCommand(ctx, 2*time.Minute, pkgDir, gnoBinary, gnoBuildArgs()...)
}
