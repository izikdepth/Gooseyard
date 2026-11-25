package api

import (
	"context"
	"encoding/json"
	"errors"
	"io"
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
	if res.Code != http.StatusServiceUnavailable {
		t.Fatalf("expected status %d, got %d. body=%s", http.StatusServiceUnavailable, res.Code, res.Body.String())
	}

	var out map[string]any
	if err := json.Unmarshal(res.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if out["status"] != "unavailable" {
		t.Fatalf("expected unavailable status, got %#v", out)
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

func TestFeeEstimateEndpoint(t *testing.T) {
	server := New(nil)
	server.RPCHTTPClient = &http.Client{Transport: roundTripFunc(func(request *http.Request) (*http.Response, error) {
		return rpcTestResponse(http.StatusOK, `{"jsonrpc":"2.0","id":"nubia","result":{"response":{"ResponseBase":{"Data":"eyJnYXMiOiIxMDAwIiwicHJpY2UiOiIxdWdub3QifQ=="}}}}`), nil
	})}
	payload := `{"network":"onyx-1","package_path":"gno.land/r/nubia/counter","creator":"g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5","files":[{"name":"counter.gno","body":"package counter\n\nfunc Render() string { return \"hi\" }"}]}`
	request := httptest.NewRequest(http.MethodPost, "/fees/estimate", strings.NewReader(payload))
	response := httptest.NewRecorder()
	server.ServeHTTP(response, request)
	if response.Code != http.StatusOK || !strings.Contains(response.Body.String(), `"source":"estimated"`) {
		t.Fatalf("expected rough-estimate 200, got %d: %s", response.Code, response.Body.String())
	}
}

func TestFeeEstimateRejectsUnknownNetwork(t *testing.T) {
	server := New(nil)
	payload := `{"network":"gnoland1","package_path":"gno.land/r/nubia/counter","creator":"g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5","files":[{"name":"counter.gno","body":"package counter"}]}`
	request := httptest.NewRequest(http.MethodPost, "/fees/estimate", strings.NewReader(payload))
	response := httptest.NewRecorder()
	server.ServeHTTP(response, request)
	if response.Code != http.StatusBadRequest || !strings.Contains(response.Body.String(), "INVALID_DEPLOY_INPUT") {
		t.Fatalf("expected invalid-network 400, got %d: %s", response.Code, response.Body.String())
	}
}

func TestDeployPrepareBuildUnavailable(t *testing.T) {
	server := New(nil)
	t.Setenv("GNO_BINARY", "/definitely/missing/gno")
	payload := `{"network":"onyx-1","package_path":"gno.land/r/nubia/counter","creator":"g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5","files":[{"name":"counter.gno","body":"package counter\n\nfunc Render() string { return \"hi\" }"}]}`
	request := httptest.NewRequest(http.MethodPost, "/deploy/prepare", strings.NewReader(payload))
	response := httptest.NewRecorder()
	server.ServeHTTP(response, request)
	if response.Code != http.StatusServiceUnavailable {
		t.Fatalf("expected status %d, got %d. body=%s", http.StatusServiceUnavailable, response.Code, response.Body.String())
	}

	var out map[string]any
	if err := json.Unmarshal(response.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	errorBody, ok := out["error"].(map[string]any)
	if !ok || errorBody["code"] != "BUILD_VALIDATION_UNAVAILABLE" {
		t.Fatalf("expected BUILD_VALIDATION_UNAVAILABLE error, got %#v", out)
	}
}

func TestDeployPrepareRejectsInvalidFile(t *testing.T) {
	server := New(nil)
	payload := `{"network":"onyx-1","package_path":"gno.land/r/nubia/counter","creator":"g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5","files":[{"name":"../secret.gno","body":"package counter"}]}`
	request := httptest.NewRequest(http.MethodPost, "/deploy/prepare", strings.NewReader(payload))
	response := httptest.NewRecorder()
	server.ServeHTTP(response, request)
	if response.Code != http.StatusBadRequest || !strings.Contains(response.Body.String(), "INVALID_DEPLOY_INPUT") {
		t.Fatalf("expected invalid-file 400, got %d: %s", response.Code, response.Body.String())
	}
}

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(request *http.Request) (*http.Response, error) {
	return f(request)
}

func rpcTestResponse(status int, body string) *http.Response {
	return &http.Response{StatusCode: status, Header: http.Header{"Content-Type": []string{"application/json"}}, Body: io.NopCloser(strings.NewReader(body))}
}

func TestChainStatusProxy(t *testing.T) {
	server := New(nil)
	server.RPCHTTPClient = &http.Client{Transport: roundTripFunc(func(request *http.Request) (*http.Response, error) {
		return rpcTestResponse(http.StatusOK, `{"jsonrpc":"2.0","id":"nubia","result":{"network":"onyx-1","latest":42}}`), nil
	})}
	request := httptest.NewRequest(http.MethodGet, "/chain/status?network=onyx-1", nil)
	response := httptest.NewRecorder()
	server.ServeHTTP(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", response.Code, response.Body.String())
	}
}

func TestChainProxyRejectsUnknownNetwork(t *testing.T) {
	server := New(nil)
	for _, path := range []string{"/chain/status?network=unknown", "/chain/balance/g1abc?network=gnoland1", "/chain/tx/AAAA?network=gnoland1"} {
		request := httptest.NewRequest(http.MethodGet, path, nil)
		response := httptest.NewRecorder()
		server.ServeHTTP(response, request)
		if response.Code != http.StatusBadRequest {
			t.Fatalf("%s: expected 400, got %d: %s", path, response.Code, response.Body.String())
		}
		if !strings.Contains(response.Body.String(), "UNKNOWN_NETWORK") {
			t.Fatalf("%s: missing structured error: %s", path, response.Body.String())
		}
	}
}

func TestChainBalanceProxyValidatesAddress(t *testing.T) {
	server := New(nil)
	request := httptest.NewRequest(http.MethodGet, "/chain/balance/not-a-gno-address?network=onyx-1", nil)
	response := httptest.NewRecorder()
	server.ServeHTTP(response, request)
	if response.Code != http.StatusBadRequest || !strings.Contains(response.Body.String(), "INVALID_ADDRESS") {
		t.Fatalf("expected invalid-address 400, got %d: %s", response.Code, response.Body.String())
	}
}

func TestChainTxProxyPendingAndRpcDown(t *testing.T) {
	pendingServer := New(nil)
	pendingServer.RPCHTTPClient = &http.Client{Transport: roundTripFunc(func(request *http.Request) (*http.Response, error) {
		return rpcTestResponse(http.StatusOK, `{"jsonrpc":"2.0","id":"nubia","error":{"code":-32603,"message":"Could not find tx result for hash #00"}}`), nil
	})}
	pendingRequest := httptest.NewRequest(http.MethodGet, "/chain/tx/AAAA?network=onyx-1", nil)
	pendingResponse := httptest.NewRecorder()
	pendingServer.ServeHTTP(pendingResponse, pendingRequest)
	if pendingResponse.Code != http.StatusOK || !strings.Contains(pendingResponse.Body.String(), "pending") {
		t.Fatalf("expected pending response, got %d: %s", pendingResponse.Code, pendingResponse.Body.String())
	}

	downServer := New(nil)
	downServer.RPCHTTPClient = &http.Client{Transport: roundTripFunc(func(request *http.Request) (*http.Response, error) {
		return nil, errors.New("RPC down")
	})}
	downRequest := httptest.NewRequest(http.MethodGet, "/chain/status?network=onyx-1", nil)
	downResponse := httptest.NewRecorder()
	downServer.ServeHTTP(downResponse, downRequest)
	if downResponse.Code != http.StatusBadGateway || !strings.Contains(downResponse.Body.String(), "RPC_UNAVAILABLE") {
		t.Fatalf("expected structured RPC down 502, got %d: %s", downResponse.Code, downResponse.Body.String())
	}
}
