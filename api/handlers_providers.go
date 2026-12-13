package api

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"Gooseyard/llm"
	"Gooseyard/ollama"
	openaiprovider "Gooseyard/openai"
)

func (s *Server) handleProviderPresets(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodOptions {
		w.Header().Set("Allow", "GET, OPTIONS")
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if !s.setCORSHeaders(w, r) {
		return
	}
	if r.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	setNoStoreHeaders(w)
	_ = json.NewEncoder(w).Encode(map[string]any{
		"presets": llm.ProviderPresets(),
	})
}

type providerModelsRequest struct {
	Provider string `json:"provider"`
	APIKey   string `json:"api_key"`
	BaseURL  string `json:"base_url,omitempty"`
}

func isNonChatModelCandidate(id string) bool {
	lower := strings.ToLower(strings.TrimSpace(id))
	for _, needle := range []string{
		"embedding", "embed-", "-embed", "whisper", "tts", "dall-e",
		"moderation", "guard", "safeguard", "realtime", "transcribe",
		"audio", "image", "imagen", "veo", "aqa", "robotics", "computer-use",
		"bge-", "all-minilm", "nomic-", "mxbai-",
	} {
		if strings.Contains(lower, needle) {
			return true
		}
	}
	return false
}

var providerModelsHTTPClient = &http.Client{
	Timeout: 15 * time.Second,
	Transport: &http.Transport{
		Proxy:                 http.ProxyFromEnvironment,
		MaxIdleConns:          32,
		MaxIdleConnsPerHost:   8,
		IdleConnTimeout:       90 * time.Second,
		TLSHandshakeTimeout:   10 * time.Second,
		ExpectContinueTimeout: 1 * time.Second,
	},
}

func fetchLiveModelsForProvider(ctx context.Context, req providerModelsRequest) ([]string, int, error) {
	kind := llm.NormalizeProviderKind(req.Provider)
	key := strings.TrimSpace(req.APIKey)
	if key == "" && !llm.AllowsEmptyAPIKey(kind) {
		return nil, http.StatusBadRequest, fmt.Errorf("%s API key is required", req.Provider)
	}

	httpClient := providerModelsHTTPClient

	switch kind {
	case "ollama":
		p, err := ollama.NewProvider(key, "", req.BaseURL)
		if err != nil {
			return nil, http.StatusBadRequest, err
		}
		models, err := p.DiscoverLocalModels(ctx)
		if err != nil {
			return nil, http.StatusBadGateway, err
		}
		return llm.RankedModels(kind, "", models), http.StatusOK, nil

	case "gemini":
		base := openaiprovider.PresetBaseURL(strings.TrimSuffix(strings.TrimSpace(req.BaseURL), "/openai"), "GOOSEYARD_GEMINI_BASE_URL", "https://generativelanguage.googleapis.com/v1beta")
		httpReq, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimRight(base, "/")+"/models", nil)
		if err != nil {
			return nil, http.StatusBadRequest, err
		}
		httpReq.Header.Set("X-goog-api-key", key)
		httpReq.Header.Set("Accept", "application/json")
		resp, err := httpClient.Do(httpReq)
		if err != nil {
			return nil, http.StatusBadGateway, err
		}
		defer resp.Body.Close()
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
		if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
			return nil, resp.StatusCode, fmt.Errorf("provider authentication failed (%d)", resp.StatusCode)
		}
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			return nil, http.StatusBadGateway, fmt.Errorf("Gemini API returned status %d", resp.StatusCode)
		}
		var catalog struct {
			Models []struct {
				Name                       string   `json:"name"`
				SupportedGenerationMethods []string `json:"supportedGenerationMethods"`
			} `json:"models"`
		}
		if err := json.Unmarshal(body, &catalog); err != nil {
			return nil, http.StatusBadGateway, err
		}
		var live []string
		for _, item := range catalog.Models {
			id := strings.TrimPrefix(strings.TrimSpace(item.Name), "models/")
			if id == "" || isNonChatModelCandidate(id) {
				continue
			}
			supports := len(item.SupportedGenerationMethods) == 0
			for _, m := range item.SupportedGenerationMethods {
				if m == "generateContent" {
					supports = true
					break
				}
			}
			if supports {
				live = append(live, id)
			}
		}
		return prioritizeLiveModels(kind, live), http.StatusOK, nil

	case "claude":
		base := openaiprovider.PresetBaseURL(req.BaseURL, "GOOSEYARD_ANTHROPIC_BASE_URL", "https://api.anthropic.com")
		httpReq, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimRight(base, "/")+"/v1/models", nil)
		if err != nil {
			return nil, http.StatusBadRequest, err
		}
		httpReq.Header.Set("x-api-key", key)
		httpReq.Header.Set("anthropic-version", "2023-06-01")
		httpReq.Header.Set("Accept", "application/json")
		resp, err := httpClient.Do(httpReq)
		if err != nil {
			return nil, http.StatusBadGateway, err
		}
		defer resp.Body.Close()
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
		if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
			return nil, resp.StatusCode, fmt.Errorf("Anthropic authentication failed (%d)", resp.StatusCode)
		}
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			return nil, http.StatusBadGateway, fmt.Errorf("Anthropic models endpoint returned %d", resp.StatusCode)
		}
		var list struct {
			Data []struct {
				ID string `json:"id"`
			} `json:"data"`
		}
		if err := json.Unmarshal(body, &list); err != nil {
			return nil, http.StatusBadGateway, err
		}
		live := make([]string, 0, len(list.Data))
		for _, item := range list.Data {
			if id := strings.TrimSpace(item.ID); id != "" && !isNonChatModelCandidate(id) {
				live = append(live, id)
			}
		}
		return prioritizeLiveModels(kind, live), http.StatusOK, nil

	default:
		var base string
		switch kind {
		case "openai":
			base = openaiprovider.PresetBaseURL(req.BaseURL, "GOOSEYARD_OPENAI_BASE_URL", openaiprovider.DefaultBaseURL)
		case "deepseek":
			base = openaiprovider.PresetBaseURL(req.BaseURL, "GOOSEYARD_DEEPSEEK_BASE_URL", openaiprovider.DeepSeekBaseURL)
		case "groq":
			base = openaiprovider.PresetBaseURL(req.BaseURL, "GOOSEYARD_GROQ_BASE_URL", openaiprovider.GroqBaseURL)
		case "openrouter":
			base = openaiprovider.PresetBaseURL(req.BaseURL, "GOOSEYARD_OPENROUTER_BASE_URL", openaiprovider.OpenRouterBaseURL)
		case "quavence":
			base = openaiprovider.PresetBaseURL(req.BaseURL, "GOOSEYARD_QUAVENCE_BASE_URL", openaiprovider.QuavenceBaseURL)
		default:
			return nil, http.StatusBadRequest, fmt.Errorf("unsupported provider: %s", req.Provider)
		}
		httpReq, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimRight(base, "/")+"/models", nil)
		if err != nil {
			return nil, http.StatusBadRequest, err
		}
		if key != "" {
			httpReq.Header.Set("Authorization", "Bearer "+key)
		}
		httpReq.Header.Set("Accept", "application/json")
		resp, err := httpClient.Do(httpReq)
		if err != nil {
			return nil, http.StatusBadGateway, err
		}
		defer resp.Body.Close()
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
		if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
			return nil, resp.StatusCode, fmt.Errorf("provider authentication failed: %s", openaiprovider.ParseAPIError(resp.StatusCode, body))
		}
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			return nil, http.StatusBadGateway, fmt.Errorf("list models: %s", openaiprovider.ParseAPIError(resp.StatusCode, body))
		}
		var list struct {
			Data []struct {
				ID string `json:"id"`
			} `json:"data"`
		}
		if err := json.Unmarshal(body, &list); err != nil {
			return nil, http.StatusBadGateway, err
		}
		live := make([]string, 0, len(list.Data))
		for _, item := range list.Data {
			if id := strings.TrimSpace(item.ID); id != "" && !isNonChatModelCandidate(id) {
				live = append(live, id)
			}
		}
		return prioritizeLiveModels(kind, live), http.StatusOK, nil
	}
}

// prioritizeLiveModels puts known ranked preset models that exist on the live
// account first (preserving capability rank), followed by other live IDs.
func prioritizeLiveModels(kind string, live []string) []string {
	liveByLower := make(map[string]string, len(live))
	for _, id := range live {
		liveByLower[strings.ToLower(id)] = id
	}
	ordered := make([]string, 0, len(live))
	seen := make(map[string]struct{}, len(live))
	for _, ranked := range llm.DefaultRankedModels(kind) {
		if actual, ok := liveByLower[strings.ToLower(ranked)]; ok {
			key := strings.ToLower(actual)
			if _, dup := seen[key]; !dup {
				seen[key] = struct{}{}
				ordered = append(ordered, actual)
			}
		}
	}
	for _, id := range live {
		key := strings.ToLower(id)
		if _, dup := seen[key]; !dup {
			seen[key] = struct{}{}
			ordered = append(ordered, id)
		}
	}
	if len(ordered) == 0 {
		return llm.DefaultRankedModels(kind)
	}
	return ordered
}

func (s *Server) handleProviderModels(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost && r.Method != http.MethodOptions {
		w.Header().Set("Allow", "POST, OPTIONS")
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if !s.setCORSHeaders(w, r) {
		return
	}
	if r.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	var req providerModelsRequest
	if err := decodeJSONBody(w, r, &req); err != nil {
		s.writeStructuredError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	models, status, err := fetchLiveModelsForProvider(r.Context(), req)
	if err != nil {
		msg := err.Error()
		if req.APIKey != "" {
			msg = strings.ReplaceAll(msg, req.APIKey, "[redacted]")
		}
		code := "provider_error"
		if status == http.StatusUnauthorized || status == http.StatusForbidden {
			code = "provider_authentication"
		} else if status == http.StatusBadRequest {
			code = "invalid_request"
		}
		s.writeStructuredError(w, status, code, truncateForResponse(msg, 240))
		return
	}
	w.Header().Set("Content-Type", "application/json")
	setNoStoreHeaders(w)
	_ = json.NewEncoder(w).Encode(map[string]any{
		"ok":       true,
		"provider": llm.NormalizeProviderKind(req.Provider),
		"models":   models,
	})
}

type staticAuditRequest struct {
	PackagePath string            `json:"pkg_path,omitempty"`
	Path        string            `json:"path,omitempty"`
	Source      string            `json:"source,omitempty"`
	Files       map[string]string `json:"files,omitempty"`
}

func (s *Server) handleStaticAudit(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost && r.Method != http.MethodOptions {
		w.Header().Set("Allow", "POST, OPTIONS")
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if !s.setCORSHeaders(w, r) {
		return
	}
	if r.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	var req staticAuditRequest
	if err := decodeJSONBody(w, r, &req); err != nil {
		s.writeStructuredError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}

	rawFiles := make(map[string]string, len(req.Files)+1)
	mcpFiles := make(map[string]string, len(req.Files)+1)
	baseToPath := make(map[string]string, len(req.Files)+1)
	for k, v := range req.Files {
		trimmedPath := strings.TrimSpace(k)
		if trimmedPath != "" && strings.TrimSpace(v) != "" {
			rawFiles[trimmedPath] = v
			base := filepath.Base(trimmedPath)
			mcpFiles[base] = v
			baseToPath[base] = trimmedPath
		}
	}
	if strings.TrimSpace(req.Source) != "" {
		relPath := strings.TrimSpace(req.Path)
		if relPath == "" || relPath == "." {
			relPath = "contract.gno"
		}
		if _, exists := rawFiles[relPath]; !exists {
			rawFiles[relPath] = req.Source
		}
		base := filepath.Base(relPath)
		if _, exists := mcpFiles[base]; !exists {
			mcpFiles[base] = req.Source
		}
		baseToPath[base] = relPath
	}
	if len(rawFiles) == 0 {
		s.writeStructuredError(w, http.StatusBadRequest, "invalid_request", "source or files required")
		return
	}

	pkgPath := strings.TrimSpace(req.PackagePath)
	if pkgPath == "" {
		pkgPath = "gno.land/r/demo/audit"
	}

	nativeReport := runNativeStaticAudit(rawFiles)
	merged := append([]StaticAuditFinding(nil), nativeReport.Findings...)
	seen := make(map[string]struct{}, len(merged)+8)
	for _, f := range merged {
		seen[strings.ToLower(f.Path)+"|"+strconv.Itoa(f.Line)+"|"+strings.ToLower(f.Rule)] = struct{}{}
	}

	ctx, cancel := context.WithTimeout(r.Context(), 4*time.Second)
	defer cancel()
	out, callErr := sharedMCPPool.callTool(ctx, "gno_indexer_audit", map[string]any{
		"pkg_path": pkgPath,
		"files":    mcpFiles,
		"format":   "json",
	}, 0)

	usedMCP := false
	if callErr == nil && strings.TrimSpace(out) != "" {
		var parsed struct {
			Findings []struct {
				Rule     string `json:"rule"`
				Severity string `json:"severity"`
				Function string `json:"function"`
				File     string `json:"file"`
				Line     int    `json:"line"`
				Message  string `json:"message"`
			} `json:"findings"`
			SecurityFindings []struct {
				Rule     string `json:"rule"`
				Severity string `json:"severity"`
				Function string `json:"function"`
				File     string `json:"file"`
				Line     int    `json:"line"`
				Message  string `json:"message"`
			} `json:"security_findings"`
		}
		if json.Unmarshal([]byte(out), &parsed) == nil {
			usedMCP = true
			rawFindings := parsed.Findings
			if len(rawFindings) == 0 {
				rawFindings = parsed.SecurityFindings
			}
			for _, f := range rawFindings {
				title := strings.TrimSpace(f.Rule)
				if title == "" {
					title = "Static security check"
				}
				if f.Function != "" {
					title = title + " (" + f.Function + ")"
				}
				sev := strings.ToLower(strings.TrimSpace(f.Severity))
				if sev == "" {
					sev = "medium"
				}
				resolvedPath := strings.TrimSpace(f.File)
				if mapped, ok := baseToPath[filepath.Base(resolvedPath)]; ok {
					resolvedPath = mapped
				}
				dedupKey := strings.ToLower(resolvedPath) + "|" + strconv.Itoa(f.Line) + "|" + strings.ToLower(strings.TrimSpace(f.Rule))
				if _, dup := seen[dedupKey]; dup {
					continue
				}
				seen[dedupKey] = struct{}{}
				merged = append(merged, StaticAuditFinding{
					Rule:        f.Rule,
					Severity:    sev,
					Function:    f.Function,
					Title:       title,
					Description: strings.TrimSpace(f.Message),
					Line:        f.Line,
					Path:        resolvedPath,
					Source:      "indexer_static",
				})
			}
		}
	}

	summary := StaticAuditSummary{
		Counts: map[string]int{
			"critical": 0,
			"high":     0,
			"medium":   0,
			"low":      0,
			"info":     0,
		},
		FilesAnalyzed:        nativeReport.Summary.FilesAnalyzed,
		FunctionsAnalyzed:    nativeReport.Summary.FunctionsAnalyzed,
		MutatingEntrypoints:  nativeReport.Summary.MutatingEntrypoints,
		ProtectedEntrypoints: nativeReport.Summary.ProtectedEntrypoints,
		HasUnitTests:         nativeReport.Summary.HasUnitTests,
	}
	finalizeAuditSummary(&summary, merged)

	w.Header().Set("Content-Type", "application/json")
	setNoStoreHeaders(w)
	_ = json.NewEncoder(w).Encode(map[string]any{
		"ok":       true,
		"used_mcp": usedMCP,
		"summary":  summary,
		"findings": merged,
	})
}
