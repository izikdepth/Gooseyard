package gno

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

var safeName = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`)

var (
	gnoBinCacheMu   sync.Mutex
	gnoBinCache     = make(map[string]string)
	resultCacheMu   sync.Mutex
	resultCache     = make(map[string]cachedGnoResult)
	inFlightGnoMu   sync.Mutex
	inFlightGnoRuns = make(map[string]*inFlightGnoCall)
)

type cachedGnoResult struct {
	res       Result
	expiresAt time.Time
}

type inFlightGnoCall struct {
	done chan struct{}
	res  Result
}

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
	envKey := os.Getenv("GNO_BINARY") + "|" + os.Getenv("GOPATH") + "|" + os.Getenv("HOME") + "|" + os.Getenv("PATH")
	gnoBinCacheMu.Lock()
	if cached, ok := gnoBinCache[envKey]; ok {
		gnoBinCacheMu.Unlock()
		return cached, nil
	}
	gnoBinCacheMu.Unlock()

	var resolved string
	gnoBinary := strings.TrimSpace(os.Getenv("GNO_BINARY"))
	if gnoBinary != "" {
		if info, err := os.Stat(gnoBinary); err == nil && !info.IsDir() {
			resolved = gnoBinary
		}
		gnoBinCacheMu.Lock()
		gnoBinCache[envKey] = resolved
		gnoBinCacheMu.Unlock()
		return resolved, nil
	}
	if path, err := exec.LookPath("gno"); err == nil && path != "" {
		resolved = path
	}
	if resolved == "" {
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
				resolved = candidate
				break
			}
		}
	}
	gnoBinCacheMu.Lock()
	gnoBinCache[envKey] = resolved
	gnoBinCacheMu.Unlock()
	return resolved, nil //nolint:golint // callers report "unavailable"
}

func gnoResultCacheKey(op, binary, name string, files []ProjectFile) string {
	h := sha256.New()
	h.Write([]byte(op))
	h.Write([]byte{0})
	h.Write([]byte(binary))
	if info, err := os.Stat(binary); err == nil {
		h.Write([]byte(strconv.FormatInt(info.Size(), 10)))
		h.Write([]byte(strconv.FormatInt(info.ModTime().UnixNano(), 10)))
	}
	h.Write([]byte{0})
	h.Write([]byte(os.Getenv("GNO_SANDBOX_BACKEND")))
	h.Write([]byte{0})
	h.Write([]byte(name))
	h.Write([]byte{0})
	sorted := make([]ProjectFile, len(files))
	copy(sorted, files)
	sort.Slice(sorted, func(i, j int) bool {
		return sorted[i].Name < sorted[j].Name
	})
	for _, f := range sorted {
		h.Write([]byte(f.Name))
		h.Write([]byte{0})
		h.Write([]byte(f.Body))
		h.Write([]byte{0})
	}
	return hex.EncodeToString(h.Sum(nil))
}

func runCachedFiles(ctx context.Context, op, name string, files []ProjectFile, fn func() Result) Result {
	if strings.TrimSpace(os.Getenv("GNO_DISABLE_RESULT_CACHE")) == "1" {
		return fn()
	}
	binary, err := resolveGnoBinary()
	if err != nil || binary == "" {
		return fn()
	}
	key := gnoResultCacheKey(op, binary, name, files)
	now := time.Now()
	resultCacheMu.Lock()
	if entry, ok := resultCache[key]; ok && now.Before(entry.expiresAt) {
		resultCacheMu.Unlock()
		return entry.res
	}
	if len(resultCache) > 256 {
		for k, v := range resultCache {
			if !now.Before(v.expiresAt) || len(resultCache) > 256 {
				delete(resultCache, k)
			}
		}
	}
	resultCacheMu.Unlock()

	inFlightGnoMu.Lock()
	if call, active := inFlightGnoRuns[key]; active {
		inFlightGnoMu.Unlock()
		select {
		case <-call.done:
			return call.res
		case <-ctx.Done():
			return Result{Status: "failed", Error: ctx.Err().Error()}
		}
	}
	call := &inFlightGnoCall{done: make(chan struct{})}
	inFlightGnoRuns[key] = call
	inFlightGnoMu.Unlock()

	res := fn()
	call.res = res
	close(call.done)

	inFlightGnoMu.Lock()
	delete(inFlightGnoRuns, key)
	inFlightGnoMu.Unlock()

	if res.Status == "passed" || (res.Status == "failed" && res.Error != "command timed out") {
		resultCacheMu.Lock()
		resultCache[key] = cachedGnoResult{res: res, expiresAt: time.Now().Add(5 * time.Minute)}
		resultCacheMu.Unlock()
	}
	return res
}

// gnoBuildArgs returns the compile-only check. Modern gno CLI has no `build`
// subcommand; `gno test -run '^$'` compiles the package and runs no tests.
func gnoBuildArgs() []string { return []string{"test", "-run", "^$", "."} }

func Build(ctx context.Context, name, source string) Result {
	return runCachedFiles(ctx, "build", name, []ProjectFile{{Name: "realm.gno", Body: source}}, func() Result {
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
	})
}

func Test(ctx context.Context, name, source string) Result {
	return runCachedFiles(ctx, "test", name, []ProjectFile{{Name: "realm.gno", Body: source}}, func() Result {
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
	})
}

func Preview(ctx context.Context, name, source string) Result {
	return Build(ctx, name, source)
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
	return runCachedFiles(ctx, "test_files", name, files, func() Result {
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
	})
}

// BuildFiles validates and builds an exact set of project files.
func BuildFiles(ctx context.Context, name string, files []ProjectFile) Result {
	return runCachedFiles(ctx, "build_files", name, files, func() Result {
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
	})
}
