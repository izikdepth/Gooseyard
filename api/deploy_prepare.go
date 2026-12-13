package api

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"Gooseyard/gno"
)

const (
	maxDeployFiles        = 32
	maxDeployFileSize     = 256 << 10
	maxDeployTotalSize    = 1 << 20
	defaultRoughGasWanted = int64(5_000_000)
)

var packagePathPattern = regexp.MustCompile(`^gno\.land/(r|p)/[a-z0-9][a-z0-9_-]*(/[a-z0-9][a-z0-9_-]*)+$`)
var fileNamePattern = regexp.MustCompile(`^[A-Za-z0-9._-]+\.(gno|toml)$`)
var packageNamePattern = regexp.MustCompile(`(?m)^\s*package\s+([A-Za-z_][A-Za-z0-9_]*)\s*$`)

// DeployProjectFile is one source file that can be included in an AddPackage message.
type DeployProjectFile struct {
	Name string `json:"name"`
	Body string `json:"body"`
}

// DeployPrepareRequest is the public input for preparing an unsigned wallet transaction.
type DeployPrepareRequest struct {
	Network     string              `json:"network"`
	PackagePath string              `json:"package_path"`
	Creator     string              `json:"creator"`
	Files       []DeployProjectFile `json:"files"`
	Memo        string              `json:"memo"`
	Source      string              `json:"source,omitempty"`
	Name        string              `json:"name,omitempty"`
}

// FeeEstimate describes a rough or simulated package-deployment fee.
type FeeEstimate struct {
	GasWanted int64 `json:"gas_wanted"`
	GasFee    struct {
		Amount string `json:"amount"`
		Denom  string `json:"denom"`
	} `json:"gas_fee"`
	MinimumGasPrice struct {
		Gas   string `json:"gas"`
		Price string `json:"price"`
	} `json:"minimum_gas_price"`
	StorageDeposit string `json:"storage_deposit,omitempty"`
	Source         string `json:"source"`
	CalculatedAt   string `json:"calculated_at"`
}

func validateDeployInput(req DeployPrepareRequest) []string {
	errorsFound := make([]string, 0)
	if _, ok := chainRPCBase(req.Network); !ok {
		errorsFound = append(errorsFound, "network must be onyx-1 or gnoland-1")
	}
	if !packagePathPattern.MatchString(strings.TrimSpace(req.PackagePath)) {
		errorsFound = append(errorsFound, "package_path must look like gno.land/r/<namespace>/<name> or gno.land/p/<namespace>/<name>")
	} else if ns := packageNamespace(req.PackagePath); strings.HasPrefix(ns, "g1") && strings.TrimSpace(req.Creator) != "" && ns != strings.TrimSpace(req.Creator) {
		errorsFound = append(errorsFound, fmt.Sprintf("package_path address namespace (%s) must match creator address (%s)", ns, strings.TrimSpace(req.Creator)))
	}
	if len(req.Creator) < 3 || !strings.HasPrefix(req.Creator, "g1") {
		errorsFound = append(errorsFound, "creator must be a Gno g1 address")
	}

	files := normalizedDeployFiles(req)
	if len(files) == 0 {
		errorsFound = append(errorsFound, "at least one project file is required")
	}
	if len(files) > maxDeployFiles {
		errorsFound = append(errorsFound, "too many project files")
	}
	totalSize := 0
	seenNames := make(map[string]struct{}, len(files))
	for _, file := range files {
		name := strings.TrimSpace(file.Name)
		if name == "" || !fileNamePattern.MatchString(name) {
			errorsFound = append(errorsFound, "invalid file name: "+name)
		}
		if _, exists := seenNames[name]; exists {
			errorsFound = append(errorsFound, "duplicate file name: "+name)
		}
		seenNames[name] = struct{}{}
		if len(file.Body) > maxDeployFileSize {
			errorsFound = append(errorsFound, "file exceeds size limit: "+name)
		}
		totalSize += len(file.Body)
	}
	if totalSize > maxDeployTotalSize {
		errorsFound = append(errorsFound, "project files exceed the total size limit")
	}
	if len(errorsFound) == 0 {
		packageName := deployPackageName(files)
		if packageName == "" {
			errorsFound = append(errorsFound, "a .gno file must contain a package declaration")
		}
	}
	return errorsFound
}

func normalizedDeployFiles(req DeployPrepareRequest) []DeployProjectFile {
	if len(req.Files) > 0 {
		files := make([]DeployProjectFile, 0, len(req.Files)+1)
		for _, file := range req.Files {
			name := strings.TrimSpace(file.Name)
			lower := strings.ToLower(name)
			// Never include test files in on-chain deployment packages.
			if strings.HasSuffix(lower, "_test.gno") || strings.HasSuffix(lower, "_filetest.gno") || strings.HasPrefix(lower, "tests/") || strings.HasPrefix(lower, "filetests/") {
				continue
			}
			files = append(files, DeployProjectFile{Name: name, Body: file.Body})
		}
		return files
	}
	if strings.TrimSpace(req.Source) == "" {
		return nil
	}
	name := strings.TrimSpace(req.Name)
	if name == "" {
		name = "gooseyard-contract"
	}
	name = strings.ToLower(deploySlugPattern.ReplaceAllString(name, "-"))
	name = strings.Trim(name, "-")
	if name == "" {
		name = "gooseyard-contract"
	}
	return []DeployProjectFile{{Name: name + ".gno", Body: req.Source}}
}

var (
	deploySlugPattern   = regexp.MustCompile(`[^a-z0-9]+`)
	deployModulePattern = regexp.MustCompile(`(?m)^(\s*module\s*=\s*)"[^"]*"`)
)

func packageNamespace(packagePath string) string {
	parts := strings.Split(strings.TrimSpace(packagePath), "/")
	if len(parts) >= 4 {
		return parts[2]
	}
	return ""
}

// syncDeployModFile keeps gnomod.toml aligned with req.PackagePath so on-chain
// /vm.m_addpkg never receives a stale demo/gooseyard module path inside files.
func syncDeployModFile(files []DeployProjectFile, packagePath string) []DeployProjectFile {
	pkgPath := strings.TrimSpace(packagePath)
	if pkgPath == "" {
		return files
	}
	hasMod := false
	out := make([]DeployProjectFile, 0, len(files)+1)
	for _, f := range files {
		if strings.EqualFold(f.Name, "gnomod.toml") {
			hasMod = true
			if deployModulePattern.MatchString(f.Body) {
				f.Body = deployModulePattern.ReplaceAllString(f.Body, `${1}"`+pkgPath+`"`)
			} else {
				f.Body = fmt.Sprintf("module = %q\n%s", pkgPath, strings.TrimSpace(f.Body)+"\n")
			}
		}
		out = append(out, f)
	}
	if !hasMod {
		out = append(out, DeployProjectFile{
			Name: "gnomod.toml",
			Body: fmt.Sprintf("module = %q\ngno = %q\n", pkgPath, gno.DefaultGnoVersion),
		})
	}
	return out
}

func deployPackageName(files []DeployProjectFile) string {
	for _, file := range files {
		if !strings.HasSuffix(strings.ToLower(file.Name), ".gno") {
			continue
		}
		match := packageNamePattern.FindStringSubmatch(file.Body)
		if len(match) == 2 {
			return match[1]
		}
	}
	return ""
}

func (s *Server) queryMinimumGasPrice(r *http.Request, network string) (string, string, error) {
	result, err := s.callChainRPC(r, network, "abci_query", map[string]any{"path": "auth/gasprice"})
	if err != nil {
		return "", "", err
	}
	resultBytes, err := json.Marshal(result)
	if err != nil {
		return "", "", err
	}
	var rpcResult struct {
		Response struct {
			ResponseBase struct {
				Data string `json:"Data"`
			} `json:"ResponseBase"`
		} `json:"response"`
	}
	if err := json.Unmarshal(resultBytes, &rpcResult); err == nil && rpcResult.Response.ResponseBase.Data != "" {
		decoded, decodeErr := base64.StdEncoding.DecodeString(rpcResult.Response.ResponseBase.Data)
		if decodeErr == nil {
			var gasPrice struct {
				Gas   string `json:"gas"`
				Price string `json:"price"`
			}
			if json.Unmarshal(decoded, &gasPrice) == nil && gasPrice.Gas != "" && gasPrice.Price != "" {
				return gasPrice.Gas, gasPrice.Price, nil
			}
		}
	}
	return "", "", fmt.Errorf("RPC returned an invalid gas price")
}

func parseCoinAmount(coin string) (int64, string) {
	coin = strings.TrimSpace(coin)
	for index, char := range coin {
		if char < '0' || char > '9' {
			amount, err := strconv.ParseInt(strings.TrimSpace(coin[:index]), 10, 64)
			if err != nil {
				return 0, "ugnot"
			}
			return amount, strings.TrimSpace(coin[index:])
		}
	}
	amount, _ := strconv.ParseInt(coin, 10, 64)
	return amount, "ugnot"
}

func (s *Server) estimateFee(r *http.Request, req DeployPrepareRequest) FeeEstimate {
	gasWanted := defaultRoughGasWanted
	for _, file := range normalizedDeployFiles(req) {
		gasWanted += int64(len(file.Body)) * 120
	}
	gasWanted = int64(float64(gasWanted) * 1.20)
	if gasWanted < 5_000_000 {
		gasWanted = 5_000_000
	}

	gasUnits := "1000"
	priceCoin := "1ugnot"
	minimumGasPriceFound := false
	if value, coin, err := s.queryMinimumGasPrice(r, req.Network); err == nil {
		gasUnits = value
		priceCoin = coin
		minimumGasPriceFound = true
	}
	priceAmount, denom := parseCoinAmount(priceCoin)
	if denom == "" {
		denom = "ugnot"
	}
	if priceAmount <= 0 {
		priceAmount = 1
	}
	gasAmount := (gasWanted*priceAmount + int64(mustParsePositive(gasUnits)) - 1) / int64(mustParsePositive(gasUnits))
	gasAmount = gasAmount + 1

	estimate := FeeEstimate{GasWanted: gasWanted, Source: "estimated", CalculatedAt: time.Now().UTC().Format(time.RFC3339)}
	estimate.GasFee.Amount = strconv.FormatInt(gasAmount, 10)
	estimate.GasFee.Denom = denom
	estimate.MinimumGasPrice.Gas = gasUnits
	estimate.MinimumGasPrice.Price = priceCoin
	estimate.StorageDeposit = strconv.FormatInt(int64(len(normalizedDeployFiles(req)[0].Body))*100, 10) + denom
	if !minimumGasPriceFound {
		estimate.Source = "estimated"
	}
	return estimate
}

func mustParsePositive(value string) int64 {
	parsed, err := strconv.ParseInt(strings.TrimSpace(value), 10, 64)
	if err != nil || parsed <= 0 {
		return 1000
	}
	return parsed
}

func (s *Server) handleFeeEstimate(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost && r.Method != http.MethodOptions {
		s.writeStructuredError(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "Use POST.")
		return
	}
	if r.Method == http.MethodOptions {
		if s.setCORSHeaders(w, r) {
			w.WriteHeader(http.StatusNoContent)
		}
		return
	}
	if !s.setCORSHeaders(w, r) {
		return
	}

	var req DeployPrepareRequest
	if err := decodeJSONBody(w, r, &req); err != nil {
		s.writeStructuredError(w, http.StatusBadRequest, "INVALID_REQUEST", "The request body is invalid or too large.")
		return
	}
	validationErrors := validateDeployInput(req)
	if len(validationErrors) > 0 {
		s.writeJSON(w, http.StatusBadRequest, map[string]any{"error": map[string]any{"code": "INVALID_DEPLOY_INPUT", "message": "Deploy input is invalid.", "details": validationErrors}})
		return
	}
	s.writeJSON(w, http.StatusOK, s.estimateFee(r, req))
}

func (s *Server) handleDeployPrepare(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost && r.Method != http.MethodOptions {
		s.writeStructuredError(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "Use POST.")
		return
	}
	if r.Method == http.MethodOptions {
		if s.setCORSHeaders(w, r) {
			w.WriteHeader(http.StatusNoContent)
		}
		return
	}
	if !s.setCORSHeaders(w, r) {
		return
	}

	var req DeployPrepareRequest
	if err := decodeJSONBody(w, r, &req); err != nil {
		s.writeStructuredError(w, http.StatusBadRequest, "INVALID_REQUEST", "The request body is invalid or too large.")
		return
	}
	validationErrors := validateDeployInput(req)
	if len(validationErrors) > 0 {
		s.writeJSON(w, http.StatusBadRequest, map[string]any{"error": map[string]any{"code": "INVALID_DEPLOY_INPUT", "message": "Deploy input is invalid.", "details": validationErrors}})
		return
	}

	files := syncDeployModFile(normalizedDeployFiles(req), req.PackagePath)
	projectName := deployPackageName(files)
	buildFiles := make([]gno.ProjectFile, 0, len(files))
	for _, file := range files {
		buildFiles = append(buildFiles, gno.ProjectFile{Name: file.Name, Body: file.Body})
	}
	buildResult := gno.BuildFiles(r.Context(), projectName, buildFiles)
	if buildResult.Status == "failed" {
		if out := strings.TrimSpace(buildResult.Output); out != "" {
			if len(out) > 600 {
				out = out[:600] + "…"
			}
			validationErrors = append(validationErrors, out)
		} else if buildResult.Error != "" {
			validationErrors = append(validationErrors, buildResult.Error)
		}
		s.writeJSON(w, http.StatusBadRequest, map[string]any{"error": map[string]any{"code": "BUILD_FAILED", "message": "The project must build before it can be prepared.", "details": validationErrors}})
		return
	}
	if buildResult.Status == "unavailable" {
		s.writeStructuredError(w, http.StatusServiceUnavailable, "BUILD_VALIDATION_UNAVAILABLE", buildResult.Error)
		return
	}

	pathParts := strings.Split(req.PackagePath, "/")
	messagePackageName := projectName
	if messagePackageName == "" {
		messagePackageName = pathParts[len(pathParts)-1]
	}
	deposit := "1ugnot"
	unsignedMessage := map[string]any{
		"messages": []map[string]any{{
			"type": "/vm.m_addpkg",
			"value": map[string]any{
				"creator": req.Creator,
				"deposit": deposit,
				"package": map[string]any{
					"name":  messagePackageName,
					"path":  req.PackagePath,
					"files": files,
				},
			},
		}},
		"memo": req.Memo,
	}
	tfee := s.estimateFee(r, req)
	warnings := make([]string, 0)
	if ns := packageNamespace(req.PackagePath); ns == "demo" || ns == "gooseyard" {
		warnings = append(warnings, fmt.Sprintf("namespace %q is a placeholder and will fail with UnauthorizedUserError unless registered to your address; use gno.land/r/%s/%s instead", ns, req.Creator, messagePackageName))
	}
	if packageExists, _ := s.packageExistsOnRPC(r, req.Network, req.PackagePath); packageExists {
		warnings = append(warnings, "package path already exists on this network")
	}

	s.writeJSON(w, http.StatusOK, map[string]any{
		"network":              req.Network,
		"package_path":         req.PackagePath,
		"creator":              req.Creator,
		"unsigned_message":     unsignedMessage,
		"suggested_gas_wanted": strconv.FormatInt(tfee.GasWanted, 10),
		"suggested_gas_fee":    tfee.GasFee.Amount + tfee.GasFee.Denom,
		"fee":                  tfee,
		"warnings":             warnings,
	})
}

func (s *Server) packageExistsOnRPC(r *http.Request, network, packagePath string) (bool, error) {
	result, err := s.callChainRPC(r, network, "abci_query", map[string]any{"path": "vm/qpkgmeta_json", "data": packagePath})
	if err != nil {
		return false, err
	}
	text, _ := json.Marshal(result)
	return strings.Contains(strings.ToLower(string(text)), `"live"`), nil
}

func sortedFileNames(files []DeployProjectFile) []string {
	names := make([]string, 0, len(files))
	for _, file := range files {
		names = append(names, file.Name)
	}
	sort.Strings(names)
	return names
}
