package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestDeployContractEndpointAcceptsOnyxRequest(t *testing.T) {
	server := New(nil)
	payload := `{
		"network": "onyx",
		"name": "counter",
		"package_path": "gno.land/r/demo/counter",
		"source": "package counter\n\nfunc Render() string { return \"hello\" }",
		"sender": "g1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq",
		"gas_wanted": "2000000",
		"gas_fee": "1000000ugnot"
	}`

	req := httptest.NewRequest(http.MethodPost, "/api/contracts/deploy", strings.NewReader(payload))
	req.Header.Set("Content-Type", "application/json")
	res := httptest.NewRecorder()

	server.ServeHTTP(res, req)

	if res.Code != http.StatusAccepted {
		t.Fatalf("expected status %d, got %d. body=%s", http.StatusAccepted, res.Code, res.Body.String())
	}

	var out map[string]any
	if err := json.Unmarshal(res.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if out["status"] != "queued" {
		t.Fatalf("expected queued status, got %#v", out["status"])
	}
	if out["network"] != "onyx" {
		t.Fatalf("expected onyx network, got %#v", out["network"])
	}
}

func TestDeployContractEndpointRejectsMissingSource(t *testing.T) {
	server := New(nil)
	payload := `{
		"network": "onyx",
		"name": "counter",
		"package_path": "gno.land/r/demo/counter"
	}`

	req := httptest.NewRequest(http.MethodPost, "/api/contracts/deploy", strings.NewReader(payload))
	req.Header.Set("Content-Type", "application/json")
	res := httptest.NewRecorder()

	server.ServeHTTP(res, req)

	if res.Code != http.StatusBadRequest {
		t.Fatalf("expected status %d, got %d. body=%s", http.StatusBadRequest, res.Code, res.Body.String())
	}
}

func TestBuildContractAuthoringPromptPrefersCosmicBullAssets(t *testing.T) {
	prompt := buildContractAuthoringPrompt("write a counter contract for gno onyx")

	for _, needle := range []string{
		"Cosmic Bull",
		"check existing Cosmic Bull assets",
		"reuse a package before creating a new one",
		"write matching test code",
		"Gno Onyx",
	} {
		if !strings.Contains(prompt, needle) {
			t.Fatalf("expected prompt to contain %q; got %s", needle, prompt)
		}
	}
}

func TestChatDoesNotAcceptAPIKeyFromQueryString(t *testing.T) {
	server := New(func(ctx context.Context, req Request) (Response, error) {
		if req.APIKey != "" {
			t.Fatalf("query-string api_key must not be used; got %q", req.APIKey)
		}
		return Response{Message: "ok"}, nil
	})

	payload := `{"provider":"claude","prompt":"hello world"}`
	req := httptest.NewRequest(http.MethodPost, "/api/chat?api_key=super-secret-key&model=claude", strings.NewReader(payload))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", "http://localhost:5173")
	res := httptest.NewRecorder()

	server.ServeHTTP(res, req)
	if res.Code != http.StatusOK {
		t.Fatalf("expected status %d, got %d. body=%s", http.StatusOK, res.Code, res.Body.String())
	}
}

func TestWorkflowPromptIncludesCoreBlockers(t *testing.T) {
	text := buildNubiaWorkflowPrompt("write a gno contract")
	for _, needle := range []string{
		"Discover before rebuilding",
		"Verify before claiming success",
		"Support implementation claims with reproducible evidence",
	} {
		if !strings.Contains(text, needle) {
			t.Fatalf("expected workflow prompt to contain %q; got %s", needle, text)
		}
	}
}

func TestWorkflowConfigLoadsSharedAssistantGuidance(t *testing.T) {
	cfg := defaultWorkflowConfig()
	if len(cfg.Modules) == 0 {
		t.Fatal("default workflow config should include prompt modules")
	}
	found := false
	for _, module := range cfg.Modules {
		if module == "01-project-assistant.md" || module == "02-start-and-environment-setup.md" || module == "03-gno-development.md" {
			found = true
			break
		}
	}
	if !found {
		t.Fatalf("expected workflow config to include assistant and project guidance; got %#v", cfg.Modules)
	}
}

func TestChatRejectsUnauthorizedOrigin(t *testing.T) {
	server := New(nil)
	payload := `{"provider":"claude","prompt":"hello world"}`
	req := httptest.NewRequest(http.MethodPost, "/api/chat", strings.NewReader(payload))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", "https://evil.example")
	res := httptest.NewRecorder()

	server.ServeHTTP(res, req)
	if res.Code != http.StatusForbidden {
		t.Fatalf("expected status %d, got %d. body=%s", http.StatusForbidden, res.Code, res.Body.String())
	}
}

func TestGnoBuildRouteReportsUnavailableWithoutGno(t *testing.T) {
	t.Setenv("GNO_BINARY", "/definitely/missing/gno")
	server := New(nil)
	payload := `{"name":"counter","source":"package counter"}`
	req := httptest.NewRequest(http.MethodPost, "/api/gno/build", strings.NewReader(payload))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", "http://localhost:5173")
	res := httptest.NewRecorder()

	server.ServeHTTP(res, req)
	if res.Code != http.StatusBadRequest {
		t.Fatalf("expected status %d, got %d. body=%s", http.StatusBadRequest, res.Code, res.Body.String())
	}

	var out map[string]any
	if err := json.Unmarshal(res.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if out["status"] != "failed" {
		t.Fatalf("expected failed status, got %#v", out)
	}
}

func TestGnoTestAndPreviewRejectMissingSource(t *testing.T) {
	server := New(nil)
	for _, path := range []string{"/api/gno/test", "/api/gno/preview"} {
		req := httptest.NewRequest(http.MethodPost, path, strings.NewReader(`{"name":"counter"}`))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", "http://localhost:5173")
		res := httptest.NewRecorder()
		server.ServeHTTP(res, req)
		if res.Code != http.StatusBadRequest {
			t.Fatalf("%s: expected status %d, got %d", path, http.StatusBadRequest, res.Code)
		}
	}
}

func TestDeployRejectsTrailingGarbageInJSONPayload(t *testing.T) {
	server := New(nil)
	payload := `{"network":"onyx","name":"counter","package_path":"gno.land/r/demo/counter","source":"package counter\n\nfunc Render() string { return \"hello\" }"}garbage`
	req := httptest.NewRequest(http.MethodPost, "/api/contracts/deploy", strings.NewReader(payload))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", "http://localhost:5173")
	res := httptest.NewRecorder()

	server.ServeHTTP(res, req)
	if res.Code != http.StatusBadRequest {
		t.Fatalf("expected status %d, got %d. body=%s", http.StatusBadRequest, res.Code, res.Body.String())
	}
}
