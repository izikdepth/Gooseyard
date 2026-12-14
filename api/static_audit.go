package api

import (
	"go/ast"
	"go/parser"
	"go/token"
	"sort"
	"strconv"
	"strings"
)

// StaticAuditFinding represents one deterministic AST/static security check result.
type StaticAuditFinding struct {
	Rule         string `json:"rule"`
	Severity     string `json:"severity"`
	Category     string `json:"category,omitempty"`
	Function     string `json:"function,omitempty"`
	Title        string `json:"title"`
	Description  string `json:"description"`
	Line         int    `json:"line"`
	EndLine      int    `json:"end_line,omitempty"`
	Path         string `json:"path,omitempty"`
	SuggestedFix string `json:"suggested_fix"`
	QuickFixCode string `json:"suggested_fix_code,omitempty"`
	Source       string `json:"source"`
}

// StaticAuditSummary captures quantitative security coverage and score metrics.
type StaticAuditSummary struct {
	Score                int            `json:"score"`
	Grade                string         `json:"grade"`
	Counts               map[string]int `json:"counts"`
	FilesAnalyzed        int            `json:"files_analyzed"`
	FunctionsAnalyzed    int            `json:"functions_analyzed"`
	MutatingEntrypoints  int            `json:"mutating_entrypoints"`
	ProtectedEntrypoints int            `json:"protected_entrypoints"`
	HasUnitTests         bool           `json:"has_unit_tests"`
}

type staticAuditReport struct {
	Findings []StaticAuditFinding
	Summary  StaticAuditSummary
}

func runNativeStaticAudit(files map[string]string) staticAuditReport {
	var findings []StaticAuditFinding
	summary := StaticAuditSummary{
		Counts: map[string]int{
			"critical": 0,
			"high":     0,
			"medium":   0,
			"low":      0,
			"info":     0,
		},
	}

	paths := make([]string, 0, len(files))
	hasTests := false
	for p := range files {
		lower := strings.ToLower(p)
		if strings.HasSuffix(lower, "_test.gno") || strings.HasSuffix(lower, "_filetest.gno") {
			hasTests = true
			continue
		}
		if strings.HasSuffix(lower, ".gno") {
			paths = append(paths, p)
		}
	}
	sort.Strings(paths)
	summary.HasUnitTests = hasTests
	summary.FilesAnalyzed = len(paths)

	// Collect package-level variable names across non-test files so method receivers
	// and package globals can both be detected accurately.
	pkgGlobals := make(map[string]struct{})
	parsedFiles := make(map[string]*ast.File, len(paths))
	fset := token.NewFileSet()

	for _, p := range paths {
		src := files[p]
		fileAST, err := parser.ParseFile(fset, p, src, parser.ParseComments)
		if err != nil || fileAST == nil {
			continue
		}
		parsedFiles[p] = fileAST
		for _, decl := range fileAST.Decls {
			gd, ok := decl.(*ast.GenDecl)
			if !ok || gd.Tok != token.VAR {
				continue
			}
			for _, spec := range gd.Specs {
				vs, ok := spec.(*ast.ValueSpec)
				if !ok {
					continue
				}
				for _, id := range vs.Names {
					pkgGlobals[id.Name] = struct{}{}
				}
			}
		}
	}

	firstContractPath := ""
	if len(paths) > 0 {
		firstContractPath = paths[0]
	}

	for _, p := range paths {
		src := files[p]
		srcLines := strings.Split(src, "\n")
		fileAST := parsedFiles[p]
		if fileAST == nil {
			continue
		}

		// 1. Deprecated std / demo imports.
		for _, imp := range fileAST.Imports {
			if imp.Path == nil {
				continue
			}
			impPath := strings.Trim(imp.Path.Value, `"`)
			line := fset.Position(imp.Pos()).Line
			if impPath == "std" {
				findings = append(findings, StaticAuditFinding{
					Rule:         "legacy-std-import",
					Severity:     "high",
					Category:     "compatibility",
					Title:        "Deprecated `std` package import",
					Description:  "Modern Gno (onyx-1 / gnoland-1) replaced monolithic `std` with `chain/runtime`, `chain/banker`, and `chain`.",
					Line:         line,
					EndLine:      line,
					Path:         p,
					SuggestedFix: "Replace `\"std\"` with `\"chain/runtime\"` (for OriginCaller/PreviousRealm/ChainHeight) and `\"chain/banker\"` (for coin transfers).",
					Source:       "ast_static",
				})
			} else if strings.HasPrefix(impPath, "gno.land/p/demo/") {
				findings = append(findings, StaticAuditFinding{
					Rule:         "legacy-demo-import",
					Severity:     "medium",
					Category:     "compatibility",
					Title:        "Legacy `gno.land/p/demo/...` import",
					Description:  "Package import `" + impPath + "` references the deprecated `/p/demo/` namespace; prefer `/p/nt/...` stdlibs or verified chain packages.",
					Line:         line,
					EndLine:      line,
					Path:         p,
					SuggestedFix: "Migrate `" + impPath + "` to the corresponding `gno.land/p/nt/...` or active network package path.",
					Source:       "ast_static",
				})
			}
		}

		// 2. Inspect every function declaration.
		for _, decl := range fileAST.Decls {
			fn, ok := decl.(*ast.FuncDecl)
			if !ok || fn.Body == nil || fn.Name == nil {
				continue
			}
			summary.FunctionsAnalyzed++
			fnName := fn.Name.Name
			startLine := fset.Position(fn.Pos()).Line
			endLine := fset.Position(fn.End()).Line
			fnMeta := inspectFuncSecurity(fset, fn, pkgGlobals)

			isReadOnlyMethod := isLikelyReadOnlyFunc(fnName, fnMeta)
			isInitOrRender := fnName == "init" || fnName == "Render" || strings.HasPrefix(fnName, "New")

			// Inspect imports to know whether chain packages are already imported.
			_ = fnMeta
			if ast.IsExported(fnName) && !isInitOrRender && fnMeta.mutatesState && !isReadOnlyMethod {
				summary.MutatingEntrypoints++
				if fnMeta.hasAuthCheck {
					summary.ProtectedEntrypoints++
				} else {
					snippet := sliceLineRange(srcLines, startLine, endLine)
					quickFix := buildAccessControlQuickFix(snippet)
					findings = append(findings, StaticAuditFinding{
						Rule:         "missing-access-control",
						Severity:     "high",
						Category:     "access-control",
						Function:     fnName,
						Title:        "Missing Access Control (" + fnName + ")",
						Description:  "Exported function `" + fnName + "` modifies persistent state or sends coins without checking caller authorization (`runtime.OriginCaller()`, `assertOwner`, etc.).",
						Line:         startLine,
						EndLine:      endLine,
						Path:         p,
						SuggestedFix: "Verify caller authorization via `runtime.OriginCaller()` or `assertOwner()` before mutating state.",
						QuickFixCode: quickFix,
						Source:       "ast_static",
					})
				}

				if fn.Recv == nil && !fnMeta.hasCurRealmParam {
					snippet := sliceLineRange(srcLines, startLine, endLine)
					findings = append(findings, StaticAuditFinding{
						Rule:         "missing-crossing-realm",
						Severity:     "medium",
						Category:     "gno-semantics",
						Function:     fnName,
						Title:        "Non-crossing exported mutator (" + fnName + ")",
						Description:  "Top-level state-mutating entrypoint `" + fnName + "` does not take `cur realm` as its first parameter.",
						Line:         startLine,
						EndLine:      endLine,
						Path:         p,
						SuggestedFix: "Add `cur realm` as the first parameter of `" + fnName + "` when meant to be called via MsgCall or cross-realm transactions.",
						QuickFixCode: buildCrossingRealmQuickFix(snippet),
						Source:       "ast_static",
					})
				}

				if !fnMeta.emitsEvent {
					findings = append(findings, StaticAuditFinding{
						Rule:         "missing-audit-event",
						Severity:     "info",
						Category:     "observability",
						Function:     fnName,
						Title:        "No state-change event in " + fnName,
						Description:  "State-changing entrypoint `" + fnName + "` does not emit a `chain.Emit(...)` audit event for indexers and monitoring.",
						Line:         startLine,
						EndLine:      endLine,
						Path:         p,
						SuggestedFix: "Call `chain.Emit(\"" + fnName + "\", ...)` after updating state.",
						Source:       "ast_static",
					})
				}
			}

			// 3. Unbounded loop performing state writes or append.
			for _, loopLine := range fnMeta.unboundedStateLoopLines {
				findings = append(findings, StaticAuditFinding{
					Rule:         "unbounded-loop-state",
					Severity:     "medium",
					Category:     "dos-gas",
					Function:     fnName,
					Title:        "Unbounded loop mutating state (" + fnName + ")",
					Description:  "Loop at line " + strconv.Itoa(loopLine) + " mutates state or grows collections inside `" + fnName + "` without an explicit upper bound.",
					Line:         loopLine,
					EndLine:      endLine,
					Path:         p,
					SuggestedFix: "Bound iterations with a pagination offset/limit constant (e.g. `const maxBatch = 100`) to prevent gas exhaustion.",
					Source:       "ast_static",
				})
			}

			// 4. Send/transfer before state mutation (reentrancy / CEI order) & unvalidated amount.
			if fnMeta.sendLine > 0 && fnMeta.lastMutateLine > fnMeta.sendLine {
				findings = append(findings, StaticAuditFinding{
					Rule:         "cei-violation",
					Severity:     "high",
					Category:     "accounting",
					Function:     fnName,
					Title:        "State update after SendCoins (" + fnName + ")",
					Description:  "`SendCoins` at line " + strconv.Itoa(fnMeta.sendLine) + " executes before final state updates at line " + strconv.Itoa(fnMeta.lastMutateLine) + " (violates Checks-Effects-Interactions).",
					Line:         fnMeta.sendLine,
					EndLine:      endLine,
					Path:         p,
					SuggestedFix: "Update balances and ledger state completely before calling `SendCoins`.",
					Source:       "ast_static",
				})
			}
			if fnMeta.amountParamCheckNeeded && fnMeta.amountLine > 0 {
				snippet := sliceLineRange(srcLines, startLine, endLine)
				paramName := fnMeta.firstAmountParam
				if paramName == "" {
					paramName = "amount"
				}
				findings = append(findings, StaticAuditFinding{
					Rule:         "unchecked-amount",
					Severity:     "high",
					Category:     "accounting",
					Function:     fnName,
					Title:        "Unchecked positive amount (" + fnName + ")",
					Description:  "Monetary parameter in `" + fnName + "` is used in arithmetic or transfer without an explicit `<= 0` validation guard.",
					Line:         fnMeta.amountLine,
					EndLine:      endLine,
					Path:         p,
					SuggestedFix: "Validate `if " + paramName + " <= 0 { panic(\"" + paramName + " must be positive\") }` at the top of `" + fnName + "`.",
					QuickFixCode: buildAmountValidationQuickFix(snippet, paramName),
					Source:       "ast_static",
				})
			}

			// 5. Block-height / timestamp predictability.
			if fnMeta.predictableRandomLine > 0 {
				findings = append(findings, StaticAuditFinding{
					Rule:         "predictable-randomness",
					Severity:     "medium",
					Category:     "logic",
					Function:     fnName,
					Title:        "Predictable chain metadata in " + fnName,
					Description:  "Line " + strconv.Itoa(fnMeta.predictableRandomLine) + " mixes block height or time with randomness/selection logic, which validators and callers can predict.",
					Line:         fnMeta.predictableRandomLine,
					EndLine:      endLine,
					Path:         p,
					SuggestedFix: "Use a commit-reveal scheme instead of block height or timestamp for selection/randomness.",
					Source:       "ast_static",
				})
			}
		}
	}

	if summary.MutatingEntrypoints > 0 && !hasTests && firstContractPath != "" {
		findings = append(findings, StaticAuditFinding{
			Rule:         "missing-unit-tests",
			Severity:     "low",
			Category:     "testing",
			Title:        "No unit test files detected",
			Description:  "Contract has " + strconv.Itoa(summary.MutatingEntrypoints) + " mutating entrypoint(s) without companion `*_test.gno` test coverage.",
			Line:         1,
			Path:         firstContractPath,
			SuggestedFix: "Add unit tests in `tests/` exercising happy paths, unauthorized callers, and boundary amounts.",
			Source:       "ast_static",
		})
	}

	finalizeAuditSummary(&summary, findings)
	return staticAuditReport{Findings: findings, Summary: summary}
}

type funcSecurityMeta struct {
	mutatesState            bool
	hasAuthCheck            bool
	hasCurRealmParam        bool
	emitsEvent              bool
	unboundedStateLoopLines []int
	sendLine                int
	lastMutateLine          int
	amountParamCheckNeeded  bool
	amountLine              int
	firstAmountParam        string
	predictableRandomLine   int
}

func inspectFuncSecurity(fset *token.FileSet, fn *ast.FuncDecl, pkgGlobals map[string]struct{}) funcSecurityMeta {
	var meta funcSecurityMeta

	recvNames := make(map[string]struct{})
	if fn.Recv != nil {
		for _, f := range fn.Recv.List {
			for _, id := range f.Names {
				recvNames[id.Name] = struct{}{}
			}
		}
	}

	amountParams := make(map[string]struct{})
	if fn.Type != nil && fn.Type.Params != nil {
		for idx, field := range fn.Type.Params.List {
			if idx == 0 {
				if id, ok := field.Type.(*ast.Ident); ok && id.Name == "realm" {
					meta.hasCurRealmParam = true
				}
			}
			for _, id := range field.Names {
				lower := strings.ToLower(id.Name)
				if lower == "amount" || lower == "amt" || lower == "deposit" || lower == "fee" || lower == "price" {
					amountParams[id.Name] = struct{}{}
					if meta.firstAmountParam == "" {
						meta.firstAmountParam = id.Name
					}
				}
			}
		}
	}

	amountValidated := false
	loopDepth := 0
	var currentLoopLine int
	loopBounded := false

	ast.Inspect(fn.Body, func(n ast.Node) bool {
		if n == nil {
			return false
		}
		line := fset.Position(n.Pos()).Line
		switch node := n.(type) {
		case *ast.ForStmt:
			loopDepth++
			currentLoopLine = line
			loopBounded = node.Cond != nil
		case *ast.RangeStmt:
			loopDepth++
			currentLoopLine = line
			loopBounded = false
		case *ast.AssignStmt:
			for _, lhs := range node.Lhs {
				if exprMutatesPackageOrReceiver(lhs, recvNames, pkgGlobals) {
					meta.mutatesState = true
					if line > meta.lastMutateLine {
						meta.lastMutateLine = line
					}
					if loopDepth > 0 && !loopBounded && currentLoopLine > 0 {
						meta.unboundedStateLoopLines = appendUniqInt(meta.unboundedStateLoopLines, currentLoopLine)
					}
				}
			}
		case *ast.IncDecStmt:
			if exprMutatesPackageOrReceiver(node.X, recvNames, pkgGlobals) {
				meta.mutatesState = true
				if line > meta.lastMutateLine {
					meta.lastMutateLine = line
				}
			}
		case *ast.BinaryExpr:
			if node.Op == token.LEQ || node.Op == token.LSS || node.Op == token.GTR || node.Op == token.GEQ {
				if identName := rootIdentName(node.X); identName != "" {
					if _, ok := amountParams[identName]; ok {
						amountValidated = true
					}
				}
			}
		case *ast.CallExpr:
			callName := exprCallName(node.Fun)
			lowerCall := strings.ToLower(callName)
			if strings.Contains(lowerCall, "origincaller") ||
				strings.Contains(lowerCall, "previousrealm") ||
				strings.Contains(lowerCall, "assertorigincall") ||
				strings.Contains(lowerCall, "assertowner") ||
				strings.Contains(lowerCall, "assertadmin") ||
				strings.Contains(lowerCall, "requireowner") ||
				strings.Contains(lowerCall, "onlyowner") ||
				strings.Contains(lowerCall, "isowner") ||
				strings.Contains(lowerCall, "isadmin") ||
				strings.Contains(lowerCall, "hasrole") ||
				strings.Contains(lowerCall, "authorize") {
				meta.hasAuthCheck = true
			}
			if strings.Contains(lowerCall, ".emit") || lowerCall == "emit" {
				meta.emitsEvent = true
			}
			if strings.Contains(lowerCall, "sendcoins") || strings.Contains(lowerCall, "payout") {
				meta.mutatesState = true
				if meta.sendLine == 0 {
					meta.sendLine = line
				}
			}
			if strings.HasSuffix(lowerCall, ".set") || strings.HasSuffix(lowerCall, ".remove") || strings.HasSuffix(lowerCall, ".delete") {
				if rootMutatesContainer(node.Fun, recvNames, pkgGlobals) {
					meta.mutatesState = true
					if line > meta.lastMutateLine {
						meta.lastMutateLine = line
					}
					if loopDepth > 0 && !loopBounded && currentLoopLine > 0 {
						meta.unboundedStateLoopLines = appendUniqInt(meta.unboundedStateLoopLines, currentLoopLine)
					}
				}
			}
			if strings.Contains(lowerCall, "chainheight") || strings.Contains(lowerCall, "time.now") {
				if fnLower := strings.ToLower(fn.Name.Name); strings.Contains(fnLower, "rand") || strings.Contains(fnLower, "draw") || strings.Contains(fnLower, "winner") || strings.Contains(fnLower, "lottery") || strings.Contains(fnLower, "roll") {
					meta.predictableRandomLine = line
				}
			}
		}
		return true
	})

	if len(amountParams) > 0 && meta.mutatesState && !amountValidated {
		meta.amountParamCheckNeeded = true
		meta.amountLine = fset.Position(fn.Pos()).Line
	}
	return meta
}

func exprMutatesPackageOrReceiver(expr ast.Expr, recvNames, pkgGlobals map[string]struct{}) bool {
	switch e := expr.(type) {
	case *ast.Ident:
		_, isGlobal := pkgGlobals[e.Name]
		return isGlobal
	case *ast.SelectorExpr:
		if id, ok := e.X.(*ast.Ident); ok {
			if _, isRecv := recvNames[id.Name]; isRecv {
				return true
			}
			if _, isGlobal := pkgGlobals[id.Name]; isGlobal {
				return true
			}
		}
		return exprMutatesPackageOrReceiver(e.X, recvNames, pkgGlobals)
	case *ast.IndexExpr:
		return exprMutatesPackageOrReceiver(e.X, recvNames, pkgGlobals)
	case *ast.StarExpr:
		return exprMutatesPackageOrReceiver(e.X, recvNames, pkgGlobals)
	}
	return false
}

func rootMutatesContainer(fun ast.Expr, recvNames, pkgGlobals map[string]struct{}) bool {
	sel, ok := fun.(*ast.SelectorExpr)
	if !ok {
		return false
	}
	return exprMutatesPackageOrReceiver(sel.X, recvNames, pkgGlobals)
}

func exprCallName(expr ast.Expr) string {
	switch e := expr.(type) {
	case *ast.Ident:
		return e.Name
	case *ast.SelectorExpr:
		left := exprCallName(e.X)
		if left != "" {
			return left + "." + e.Sel.Name
		}
		return e.Sel.Name
	}
	return ""
}

func rootIdentName(expr ast.Expr) string {
	if id, ok := expr.(*ast.Ident); ok {
		return id.Name
	}
	return ""
}

func appendUniqInt(list []int, v int) []int {
	for _, x := range list {
		if x == v {
			return list
		}
	}
	return append(list, v)
}

func isLikelyReadOnlyFunc(name string, meta funcSecurityMeta) bool {
	if meta.mutatesState {
		return false
	}
	lower := strings.ToLower(name)
	for _, prefix := range []string{"get", "read", "query", "view", "is", "has", "balance", "owner", "admin", "info", "list", "count", "render"} {
		if strings.HasPrefix(lower, prefix) {
			return true
		}
	}
	return true
}

func sliceLineRange(lines []string, startLine, endLine int) string {
	if startLine < 1 {
		startLine = 1
	}
	if endLine > len(lines) {
		endLine = len(lines)
	}
	if startLine > endLine || len(lines) == 0 {
		return ""
	}
	return strings.Join(lines[startLine-1:endLine], "\n")
}

func buildAccessControlQuickFix(snippet string) string {
	if strings.TrimSpace(snippet) == "" {
		return ""
	}
	idx := strings.Index(snippet, "{")
	if idx < 0 {
		return ""
	}
	head := snippet[:idx+1]
	tail := snippet[idx+1:]
	guard := "\n\tcaller := runtime.OriginCaller()\n\tif caller != owner { // TODO: replace `owner` with your authorized admin address\n\t\tpanic(\"unauthorized caller\")\n\t}"
	return head + guard + tail
}

func buildAmountValidationQuickFix(snippet, paramName string) string {
	if strings.TrimSpace(snippet) == "" || strings.TrimSpace(paramName) == "" {
		return ""
	}
	idx := strings.Index(snippet, "{")
	if idx < 0 {
		return ""
	}
	head := snippet[:idx+1]
	tail := snippet[idx+1:]
	guard := "\n\tif " + paramName + " <= 0 {\n\t\tpanic(\"" + paramName + " must be positive\")\n\t}"
	return head + guard + tail
}

func buildCrossingRealmQuickFix(snippet string) string {
	if strings.TrimSpace(snippet) == "" {
		return ""
	}
	openParen := strings.Index(snippet, "(")
	closeParen := -1
	if openParen >= 0 {
		closeParen = strings.Index(snippet[openParen+1:], ")")
	}
	if openParen < 0 || closeParen < 0 {
		return ""
	}
	params := strings.TrimSpace(snippet[openParen+1 : openParen+1+closeParen])
	if params == "" {
		return snippet[:openParen+1] + "cur realm" + snippet[openParen+1:]
	}
	return snippet[:openParen+1] + "cur realm, " + snippet[openParen+1:]
}

func finalizeAuditSummary(summary *StaticAuditSummary, findings []StaticAuditFinding) {
	penalty := 0
	for _, f := range findings {
		sev := strings.ToLower(f.Severity)
		summary.Counts[sev]++
		switch sev {
		case "critical":
			penalty += 25
		case "high":
			penalty += 15
		case "medium":
			penalty += 8
		case "low":
			penalty += 3
		case "info":
			penalty += 1
		}
	}
	score := 100 - penalty
	if score < 0 {
		score = 0
	}
	summary.Score = score
	switch {
	case score >= 90:
		summary.Grade = "A"
	case score >= 75:
		summary.Grade = "B"
	case score >= 55:
		summary.Grade = "C"
	default:
		summary.Grade = "D"
	}
}
