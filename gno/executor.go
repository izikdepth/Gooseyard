package gno

import (
	"context"
	"errors"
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
		base = filepath.Join(os.TempDir(), "gooseyard-gno")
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
	moduleFile := "module = \"gno.land/r/gooseyard/" + name + "\"\ngno = \"" + DefaultGnoVersion + "\"\n"
	if err := os.WriteFile(filepath.Join(pkgDir, "gnomod.toml"), []byte(moduleFile), 0o600); err != nil {
		return "", err
	}
	if err := os.WriteFile(filepath.Join(pkgDir, "realm.gno"), []byte(source), 0o600); err != nil {
		return "", err
	}
	return pkgDir, nil
}

// DefaultGnoVersion matches the module version the generation API writes.
const DefaultGnoVersion = "0.9"

// resolveGnoBinary returns the configured or discovered gno executable.
func resolveGnoBinary() (string, error) {
	gnoBinary := strings.TrimSpace(os.Getenv("GNO_BINARY"))
	if gnoBinary != "" {
		info, err := os.Stat(gnoBinary)
		if err != nil || info.IsDir() {
			return "", nil
		}
		return gnoBinary, nil
	}
	if path, err := exec.LookPath("gno"); err == nil && path != "" {
		return path, nil
	}
	var candidates []string
	candidates = append(candidates,
		"/usr/local/bin/gno",
		"/sandbox-tools/bin/gno",
		"/opt/gno/bin/gno",
	)
	if gopath := strings.TrimSpace(os.Getenv("GOPATH")); gopath != "" {
		candidates = append(candidates, filepath.Join(gopath, "bin", "gno"))
	}
	if home, err := os.UserHomeDir(); err == nil && home != "" {
		candidates = append(candidates,
			filepath.Join(home, ".local", "bin", "gno"),
			filepath.Join(home, "go", "bin", "gno"),
			filepath.Join(home, ".gno", "bin", "gno"),
		)
	}
	for _, candidate := range candidates {
		if info, err := os.Stat(candidate); err == nil && !info.IsDir() {
			return candidate, nil
		}
	}
	return "", nil //nolint:golint // callers report "unavailable"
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
	return runSandboxed(ctx, defaultTimeout, pkgDir, gnoBinary, gnoBuildArgs()...)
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
	return runSandboxed(ctx, defaultTimeout, pkgDir, gnoBinary, "test", "-v", ".")
}

func Preview(ctx context.Context, name, source string) Result {
	pkgDir, err := writeSource(name, source)
	if err != nil {
		return Result{Status: "failed", Error: err.Error()}
	}
	defer os.RemoveAll(pkgDir)
	gnoBinary, resolveErr := resolveGnoBinary()
	if resolveErr != nil || gnoBinary == "" {
		return Result{Status: "unavailable", Error: "gno executable is not installed or GNO_BINARY is not configured"}
	}
	return runSandboxed(ctx, defaultTimeout, pkgDir, gnoBinary, "test", "-run", "^$", ".")
}

func writeFiles(name string, files []ProjectFile) (string, error) {
	if err := validateName(name); err != nil {
		return "", err
	}
	base := os.Getenv("GNO_WORKDIR")
	if base == "" {
		base = filepath.Join(os.TempDir(), "gooseyard-gno")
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
		moduleFile := "module = \"gno.land/r/gooseyard/" + name + "\"\ngno = \"" + DefaultGnoVersion + "\"\n"
		if err := os.WriteFile(filepath.Join(pkgDir, "gnomod.toml"), []byte(moduleFile), 0o600); err != nil {
			return "", err
		}
	}
	pkgDirAbs, err := filepath.Abs(pkgDir)
	if err != nil {
		return "", err
	}
	for _, file := range files {
		if file.Name == "" {
			return "", errors.New("file name is required")
		}
		cleanName := filepath.Clean(file.Name)
		if cleanName == "." || cleanName == ".." || filepath.IsAbs(cleanName) ||
			strings.HasPrefix(cleanName, ".."+string(filepath.Separator)) ||
			strings.Contains(cleanName, string(filepath.Separator)+"..") {
			return "", errors.New("invalid project file name")
		}
		fullPath, absErr := filepath.Abs(filepath.Join(pkgDirAbs, cleanName))
		if absErr != nil {
			return "", errors.New("invalid project file name")
		}
		rel, relErr := filepath.Rel(pkgDirAbs, fullPath)
		if relErr != nil || rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
			return "", errors.New("invalid project file name")
		}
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
	return runSandboxed(ctx, defaultTimeout, pkgDir, gnoBinary, "test", "-v", ".")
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
	return runSandboxed(ctx, defaultTimeout, pkgDir, gnoBinary, gnoBuildArgs()...)
}
