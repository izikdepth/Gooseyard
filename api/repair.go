package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"Gooseyard/claude"
	"Gooseyard/gno"
	"Gooseyard/llm"
)

var unusedImportErrPattern = regexp.MustCompile(`([^:\s]+\.gno):(?:\d+:){1,2}\s*"([^"]+)"\s+imported and not used`)
var emptyImportBlockPattern = regexp.MustCompile(`(?m)^import\s*\(\s*\)\s*\n?`)

func collectGnoProjectFiles(packagePath string, operations []GenerationOperation) ([]gno.ProjectFile, map[string]string) {
	packageBase := packagePathBase(packagePath)
	packageFiles := make([]gno.ProjectFile, 0, len(operations))
	filesMap := make(map[string]string, len(operations))
	seenNames := make(map[string]struct{}, len(operations))
	for _, op := range operations {
		if (op.Op == "create" || op.Op == "update") && strings.HasSuffix(strings.ToLower(op.Path), ".gno") && op.Content != "" {
			lower := strings.ToLower(op.Path)
			if strings.HasSuffix(lower, "_filetest.gno") {
				continue
			}
			name := op.Path
			if strings.HasPrefix(lower, "tests/") {
				name = filepath.Base(op.Path)
			} else if packageBase != "" && strings.HasPrefix(lower, strings.ToLower(packageBase)+"/tests/") {
				name = filepath.Base(op.Path)
			} else if packageBase != "" && strings.HasPrefix(lower, strings.ToLower(packageBase)+"/") {
				name = name[len(packageBase)+1:]
			}
			key := strings.ToLower(name)
			if _, exists := seenNames[key]; exists {
				continue
			}
			seenNames[key] = struct{}{}
			packageFiles = append(packageFiles, gno.ProjectFile{Name: name, Body: op.Content})
			filesMap[name] = op.Content
		}
	}
	return packageFiles, filesMap
}

func runAutoTestOperations(ctx context.Context, packagePath string, operations []GenerationOperation) *gno.Result {
	packageFiles, _ := collectGnoProjectFiles(packagePath, operations)
	if len(packageFiles) == 0 {
		return nil
	}
	testCtx, testCancel := context.WithTimeout(ctx, 120*time.Second)
	result := gno.TestFiles(testCtx, packagePathBase(packagePath), packageFiles)
	testCancel()
	return &result
}

type verificationOutcome struct {
	Passed     bool
	Diagnostic string
	TestResult *gno.Result
}

func verifyOperationsForRepair(ctx context.Context, packagePath string, operations []GenerationOperation) verificationOutcome {
	projectFiles, filesMap := collectGnoProjectFiles(packagePath, operations)
	if len(projectFiles) == 0 {
		return verificationOutcome{Passed: true}
	}

	var diagParts []string
	var indexerFailed bool

	// 1. Static syntax/import/symbol check via pooled gooseyard-mcp indexer (fast).
	mcpCtx, mcpCancel := context.WithTimeout(ctx, 10*time.Second)
	out, callErr := sharedMCPPool.callTool(mcpCtx, "gno_indexer_verify", map[string]any{
		"pkg_path":     packagePath,
		"files":        filesMap,
		"run_gno_test": false,
	}, 0)
	mcpCancel()
	if callErr == nil && strings.TrimSpace(out) != "" {
		var parsed struct {
			Valid        *bool    `json:"valid"`
			SyntaxErrors []string `json:"syntax_errors"`
			ImportErrors []string `json:"import_errors"`
			SymbolErrors []string `json:"symbol_errors"`
			Error        string   `json:"error"`
		}
		if json.Unmarshal([]byte(out), &parsed) == nil && parsed.Error == "" && parsed.Valid != nil {
			if len(parsed.SyntaxErrors) > 0 {
				indexerFailed = true
				diagParts = append(diagParts, "Syntax errors:\n- "+strings.Join(parsed.SyntaxErrors, "\n- "))
			}
			if len(parsed.ImportErrors) > 0 {
				indexerFailed = true
				diagParts = append(diagParts, "Import errors:\n- "+strings.Join(parsed.ImportErrors, "\n- "))
			}
			if len(parsed.SymbolErrors) > 0 {
				indexerFailed = true
				diagParts = append(diagParts, "Symbol errors:\n- "+strings.Join(parsed.SymbolErrors, "\n- "))
			}
		}
	}

	// Skip slow local gno test when static indexer verification already found compile errors.
	if indexerFailed {
		return verificationOutcome{
			Passed:     false,
			Diagnostic: strings.TrimSpace(strings.Join(diagParts, "\n\n")),
		}
	}

	// 2. Local gno compiler + unit test execution.
	res := runAutoTestOperations(ctx, packagePath, operations)
	if res == nil {
		return verificationOutcome{Passed: true}
	}
	resPassed := strings.EqualFold(res.Status, "passed")
	toolchainMissing := strings.EqualFold(res.Status, "unavailable") || strings.Contains(res.Error, "is not installed or GNO_BINARY is not configured")
	if !resPassed && !toolchainMissing {
		msg := strings.TrimSpace(res.Output)
		if msg == "" {
			msg = strings.TrimSpace(res.Error)
		} else if errText := strings.TrimSpace(res.Error); errText != "" && !strings.Contains(msg, errText) {
			msg += "\n" + errText
		}
		if msg != "" {
			diagParts = append(diagParts, "gno test / build output:\n"+truncateForResponse(msg, 2000))
		}
	}
	passed := resPassed || toolchainMissing
	return verificationOutcome{
		Passed:     passed,
		Diagnostic: strings.TrimSpace(strings.Join(diagParts, "\n\n")),
		TestResult: res,
	}
}

func (s *Server) verifyOperations(ctx context.Context, packagePath string, operations []GenerationOperation) verificationOutcome {
	if s != nil && s.verifyFunc != nil {
		return s.verifyFunc(ctx, packagePath, operations)
	}
	return verifyOperationsForRepair(ctx, packagePath, operations)
}

func (s *Server) completeRepairRequest(ctx context.Context, req ContractGenerationRequest, prompt string) (string, error) {
	cfg := llm.ProviderConfig{Name: req.Provider, APIKey: req.APIKey, Model: req.Model}
	if s != nil && s.repairCompleteFn != nil {
		return s.repairCompleteFn(ctx, cfg, prompt)
	}
	failReq := Request{
		Provider:          req.Provider,
		APIKey:            req.APIKey,
		Model:             req.Model,
		FallbackModels:    req.FallbackModels,
		FallbackProviders: req.FallbackProviders,
		AutoSwitch:        req.AutoSwitch,
	}
	targets := buildProviderFailoverQueue(failReq)
	out, _, err := executeAttemptWithFailover(ctx, targets, func(attemptCtx context.Context, target providerAttemptTarget, model string) (string, bool, error) {
		text, callErr := completeProviderText(attemptCtx, llm.ProviderConfig{Name: target.Provider, APIKey: target.APIKey, Model: model}, prompt)
		if callErr != nil {
			return "", false, errors.New(redactTargetKeys(callErr.Error(), targets))
		}
		return text, false, nil
	})
	if err != nil {
		return "", errors.New(redactTargetKeys(err.Error(), targets))
	}
	return out, nil
}

func completeProviderText(ctx context.Context, cfg llm.ProviderConfig, prompt string) (string, error) {
	if err := cfg.Validate(); err != nil {
		return "", err
	}
	provider, err := ResolveProvider(cfg)
	if err != nil {
		return "", err
	}
	switch typed := provider.(type) {
	case claude.Provider:
		return typed.StreamText(ctx, prompt, func(string) error { return nil })
	case chatStreamProvider:
		return typed.StreamText(ctx, prompt, func(string) error { return nil })
	default:
		return "", fmt.Errorf("unsupported provider: %s", cfg.Name)
	}
}

// applyDeterministicGnoFixes resolves trivial deterministic compiler errors
// (such as unused imports) cleanly in Go without spending an LLM repair call.
func applyDeterministicGnoFixes(diagnostic string, operations []GenerationOperation) ([]GenerationOperation, bool) {
	matches := unusedImportErrPattern.FindAllStringSubmatch(diagnostic, -1)
	if len(matches) == 0 {
		return operations, false
	}
	unusedByFile := make(map[string]map[string]struct{})
	for _, m := range matches {
		base := strings.ToLower(filepath.Base(strings.TrimSpace(m[1])))
		pkg := strings.TrimSpace(m[2])
		if base == "" || pkg == "" {
			continue
		}
		if unusedByFile[base] == nil {
			unusedByFile[base] = make(map[string]struct{})
		}
		unusedByFile[base][pkg] = struct{}{}
	}
	if len(unusedByFile) == 0 {
		return operations, false
	}

	updated := make([]GenerationOperation, len(operations))
	copy(updated, operations)
	changed := false
	for i, op := range updated {
		if (op.Op != "create" && op.Op != "update") || op.Content == "" {
			continue
		}
		pkgs := unusedByFile[strings.ToLower(filepath.Base(op.Path))]
		if len(pkgs) == 0 {
			continue
		}
		newContent, fileChanged := removeImportSpecs(op.Content, pkgs)
		if fileChanged {
			updated[i].Content = newContent
			changed = true
		}
	}
	return updated, changed
}

func removeImportSpecs(content string, targets map[string]struct{}) (string, bool) {
	lines := strings.Split(strings.ReplaceAll(content, "\r\n", "\n"), "\n")
	out := make([]string, 0, len(lines))
	changed := false
	for _, line := range lines {
		trimmed := strings.TrimSpace(line)
		removed := false
		for pkg := range targets {
			quoted := `"` + pkg + `"`
			if trimmed == quoted || trimmed == "import "+quoted || strings.HasSuffix(trimmed, " "+quoted) {
				removed = true
				changed = true
				break
			}
		}
		if !removed {
			out = append(out, line)
		}
	}
	if !changed {
		return content, false
	}
	// Clean up empty `import (\n)` blocks if removing all specs emptied one.
	joined := strings.Join(out, "\n")
	joined = emptyImportBlockPattern.ReplaceAllString(joined, "")
	return joined, true
}

func identifyFailingOperationPaths(diagnostic string, operations []GenerationOperation) map[string]bool {
	failing := make(map[string]bool)
	lowerDiag := strings.ToLower(diagnostic)
	for _, op := range operations {
		if (op.Op != "create" && op.Op != "update") || !strings.HasSuffix(strings.ToLower(op.Path), ".gno") {
			continue
		}
		base := strings.ToLower(filepath.Base(op.Path))
		if strings.Contains(lowerDiag, strings.ToLower(op.Path)) || (base != "" && strings.Contains(lowerDiag, base)) {
			failing[op.Path] = true
		}
	}
	if len(failing) == 0 {
		for _, op := range operations {
			if (op.Op == "create" || op.Op == "update") && strings.HasSuffix(strings.ToLower(op.Path), ".gno") {
				failing[op.Path] = true
			}
		}
	}
	return failing
}

func extractExportedSignatureSummary(content string) string {
	lines := strings.Split(strings.ReplaceAll(content, "\r\n", "\n"), "\n")
	var sigs []string
	for _, line := range lines {
		t := strings.TrimSpace(line)
		switch {
		case strings.HasPrefix(t, "package "),
			strings.HasPrefix(t, "type "),
			strings.HasPrefix(t, "const "),
			strings.HasPrefix(t, "func "):
			sig := t
			if idx := strings.Index(sig, "{"); idx > 0 {
				sig = sig[:idx]
			}
			sig = strings.TrimSpace(sig)
			if sig != "" {
				sigs = append(sigs, sig)
			}
		}
		if len(sigs) >= 24 {
			break
		}
	}
	return strings.Join(sigs, "\n")
}

func mergeRepairedOperations(existing, repaired []GenerationOperation) []GenerationOperation {
	byPath := make(map[string]GenerationOperation, len(repaired))
	for _, op := range repaired {
		if (op.Op == "create" || op.Op == "update") && op.Path != "" && op.Content != "" {
			byPath[strings.ToLower(op.Path)] = op
		}
	}
	if len(byPath) == 0 {
		return nil
	}
	merged := make([]GenerationOperation, 0, len(existing)+len(repaired))
	seen := make(map[string]struct{}, len(existing)+len(repaired))
	for _, op := range existing {
		key := strings.ToLower(op.Path)
		seen[key] = struct{}{}
		if rep, ok := byPath[key]; ok {
			merged = append(merged, rep)
		} else {
			merged = append(merged, op)
		}
	}
	for _, op := range repaired {
		if (op.Op != "create" && op.Op != "update") || op.Path == "" || op.Content == "" {
			continue
		}
		key := strings.ToLower(op.Path)
		if _, exists := seen[key]; !exists {
			seen[key] = struct{}{}
			merged = append(merged, op)
		}
	}
	return merged
}

func buildRepairContractPrompt(packagePath, network, diagnostic string, operations []GenerationOperation) string {
	normNet := normalizeNetwork(network)
	clause := packageClauseFor(packagePath)
	failingPaths := identifyFailingOperationPaths(diagnostic, operations)

	var failingBuf strings.Builder
	var referenceBuf strings.Builder
	for _, op := range operations {
		if (op.Op != "create" && op.Op != "update") || op.Content == "" || strings.HasSuffix(strings.ToLower(op.Path), "gnomod.toml") {
			continue
		}
		if failingPaths[op.Path] {
			fmt.Fprintf(&failingBuf, "=== %s ===\n%s\n", op.Path, truncateForResponse(op.Content, 3800))
		} else if sigs := extractExportedSignatureSummary(op.Content); sigs != "" {
			fmt.Fprintf(&referenceBuf, "=== %s (passing reference signatures, do not rewrite unless needed) ===\n%s\n", op.Path, sigs)
		}
	}
	refBlock := ""
	if referenceBuf.Len() > 0 {
		refBlock = "\nPASSING FILES SIGNATURES (read-only context):\n" + wrapUntrustedData("passing_signatures", truncateForResponse(referenceBuf.String(), 2000)) + "\n"
	}

	return fmt.Sprintf(`You are fixing Gno compiler/verifier errors in a generated smart contract for %s.
Package path: %s (package clause MUST be %q in every .gno file).
Rules:
- Return ONLY updated operations for the FAILING file(s) listed below; untouched passing files are preserved automatically.
- Fix every reported syntax, import, symbol, type, or test error while keeping all requested contract behavior.
- NEVER import deprecated "std" in contract or test files; in tests use "testing", "chain", "chain/runtime", "chain/runtime/unsafe", or address("g1...") instead of std.DerivePkgAddr / std.Test*.
- Never put import "testing" or Test* inside contract files; keep tests under tests/<name>_test.gno.
- Never emit gnomod.toml.

%s

COMPILER / VERIFIER ERRORS (fix all of these):
%s%s

FAILING FILE(S) TO FIX:
%s

Reply with ONLY a JSON object matching:
{"summary":"fixed compiler/test errors","operations":[{"op":"update","path":"<failing/path.gno>","content":"package %s\n...","reason":"..."}]}`,
		networkTargetLabel(normNet), packagePath, clause, modernGnoStdlibReference(),
		wrapUntrustedData("compiler_errors", truncateForResponse(diagnostic, 2200)),
		refBlock,
		wrapUntrustedData("failing_files", truncateForResponse(failingBuf.String(), 6000)),
		clause)
}

func (s *Server) repairGeneratedOperations(
	ctx context.Context,
	req ContractGenerationRequest,
	packagePath, network, mode string,
	contextMap map[string]struct{},
	operations []GenerationOperation,
	warnings []string,
	diagnostics []GenerationDiagnostic,
	notifyStatus func(phase, message string),
) ([]GenerationOperation, []string, []GenerationDiagnostic, *gno.Result) {
	outcome := s.verifyOperations(ctx, packagePath, operations)
	if outcome.Passed || strings.TrimSpace(outcome.Diagnostic) == "" {
		return operations, warnings, diagnostics, outcome.TestResult
	}

	// Deterministic zero-token cleanup (e.g. unused imports) before invoking LLM repair.
	if cleanedOps, changed := applyDeterministicGnoFixes(outcome.Diagnostic, operations); changed {
		cleanCheck := s.verifyOperations(ctx, packagePath, cleanedOps)
		if cleanCheck.Passed {
			warnings = append(warnings, "Automatically cleaned unused imports after compiler check.")
			return cleanedOps, warnings, diagnostics, cleanCheck.TestResult
		}
		// Keep cleaned operations and updated diagnostic so LLM repair doesn't fight unused imports.
		if strings.TrimSpace(cleanCheck.Diagnostic) != "" {
			operations = cleanedOps
			outcome = cleanCheck
		}
	}

	if envInt("GOOSEYARD_AUTO_REPAIR", 1) != 1 {
		if outcome.TestResult == nil {
			outcome.TestResult = runAutoTestOperations(ctx, packagePath, operations)
		}
		return operations, warnings, diagnostics, outcome.TestResult
	}
	if notifyStatus != nil {
		notifyStatus("repairing", "Compiler or verifier errors found; running surgical auto-repair pass...")
	}
	repairPrompt := buildRepairContractPrompt(packagePath, network, outcome.Diagnostic, operations)
	repairCtx, cancel := context.WithTimeout(ctx, 120*time.Second)
	repairedRaw, repairErr := s.completeRepairRequest(repairCtx, req, repairPrompt)
	cancel()
	if repairErr != nil {
		warnings = append(warnings, "Auto-repair attempt failed before completion; returning initial files.")
		if outcome.TestResult == nil {
			outcome.TestResult = runAutoTestOperations(ctx, packagePath, operations)
		}
		return operations, warnings, diagnostics, outcome.TestResult
	}
	repairedParsed, _, parseErr := parseGeneratedOperationsWithPackage(repairedRaw, packagePath)
	if parseErr != nil {
		warnings = append(warnings, "Auto-repair output could not be parsed; returning initial files.")
		if outcome.TestResult == nil {
			outcome.TestResult = runAutoTestOperations(ctx, packagePath, operations)
		}
		return operations, warnings, diagnostics, outcome.TestResult
	}
	repairedSubset, repairedWarn := validateGenerateOperations(repairedParsed.Operations, mode, contextMap)
	mergedOps := mergeRepairedOperations(operations, repairedSubset)
	if len(mergedOps) == 0 {
		mergedOps = repairedSubset
	}
	mergedOps, modWarn, repairedDiag := normalizeGeneratedPackageFiles(packagePath, mergedOps)
	if len(mergedOps) == 0 {
		if outcome.TestResult == nil {
			outcome.TestResult = runAutoTestOperations(ctx, packagePath, operations)
		}
		return operations, warnings, diagnostics, outcome.TestResult
	}
	warnings = append(warnings, repairedWarn...)
	warnings = append(warnings, modWarn...)
	warnings = append(warnings, "Auto-repaired generated contract after compiler/verifier check.")
	if len(repairedDiag) > 0 {
		diagnostics = repairedDiag
	}
	recheck := s.verifyOperations(ctx, packagePath, mergedOps)
	if recheck.TestResult == nil && !recheck.Passed {
		recheck.TestResult = &gno.Result{Status: "failed", Output: recheck.Diagnostic, Error: "gno verification failed after auto-repair"}
	}
	return mergedOps, warnings, diagnostics, recheck.TestResult
}
