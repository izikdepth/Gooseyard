package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"Gooseyard/llm"
)

func TestStreamingSwitchesModelsAndBackupProvidersOnLimitAndOutage(t *testing.T) {
	t.Setenv("GOOSEYARD_AUTO_TEST", "0")
	t.Setenv("GOOSEYARD_DISCOVERY_PHASE", "0")

	var dsModels []string
	dsServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Model string `json:"model"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		dsModels = append(dsModels, body.Model)
		w.Header().Set("Content-Type", "application/json")
		if body.Model == "deepseek-chat" {
			w.WriteHeader(http.StatusTooManyRequests)
			_, _ = w.Write([]byte(`{"error":{"message":"rate limit reached for deepseek-chat"}}`))
			return
		}
		w.WriteHeader(http.StatusServiceUnavailable)
		_, _ = w.Write([]byte(`{"error":{"message":"deepseek-reasoner temporarily overloaded"}}`))
	}))
	defer dsServer.Close()

	var openaiModels []string
	openaiServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Model string `json:"model"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		openaiModels = append(openaiModels, body.Model)
		if body.Model == "gpt-6.2-sol" {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusTooManyRequests)
			_, _ = w.Write([]byte(`{"error":{"message":"quota exceeded"}}`))
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		payload, _ := json.Marshal(map[string]any{
			"choices": []map[string]any{{
				"delta": map[string]any{
					"content": `{"summary":"switched ok","operations":[{"op":"create","path":"dao/dao.gno","content":"package dao\nfunc Ping() string { return \"ok\" }","reason":"realm"}]}`,
				},
				"finish_reason": "stop",
			}},
		})
		fmt.Fprintf(w, "data: %s\n\ndata: [DONE]\n\n", payload)
	}))
	defer openaiServer.Close()

	t.Setenv("GOOSEYARD_DEEPSEEK_BASE_URL", dsServer.URL+"/v1")
	t.Setenv("GOOSEYARD_OPENAI_BASE_URL", openaiServer.URL+"/v1")

	server := New(nil)
	reqBody := `{
		"network": "onyx-1",
		"name": "dao",
		"package_path": "gno.land/r/demo/dao",
		"prompt": "Build a ping realm",
		"provider": "deepseek",
		"api_key": "ds-secret-key-999",
		"model": "deepseek-chat",
		"discover": false,
		"auto_test": false,
		"fallback_providers": [
			{"provider": "openai", "api_key": "oa-secret-key-888", "model": "gpt-6.2-sol", "fallback_models": ["gpt-5"], "label": "ChatGPT Backup"}
		]
	}`
	req := httptest.NewRequest(http.MethodPost, "/api/contracts/generate?stream=1", strings.NewReader(reqBody))
	req.Header.Set("Accept", "text/event-stream")
	res := httptest.NewRecorder()
	server.handleGenerateContract(res, req)

	body := res.Body.String()
	if res.Code != http.StatusOK {
		t.Fatalf("expected 200 SSE response, got %d: %s", res.Code, body)
	}
	if len(dsModels) != 2 || dsModels[0] != "deepseek-chat" || dsModels[1] != "deepseek-reasoner" {
		t.Fatalf("expected DeepSeek ranked model progression, got %v", dsModels)
	}
	if len(openaiModels) != 2 || openaiModels[0] != "gpt-6.2-sol" || openaiModels[1] != "gpt-5" {
		t.Fatalf("expected OpenAI backup ranked model progression, got %v", openaiModels)
	}
	for _, want := range []string{`"phase":"switching"`, `event: done`, `Auto-switched AI`, `package dao`} {
		if !strings.Contains(body, want) {
			t.Fatalf("SSE output missing %q:\n%s", want, body)
		}
	}
	for _, secret := range []string{"ds-secret-key-999", "oa-secret-key-888"} {
		if strings.Contains(body, secret) {
			t.Fatalf("API key %q leaked into SSE response!", secret)
		}
	}
}

func TestExecuteSkipsRemainingModelsOnAuthErrorAndRespectsAutoSwitchOff(t *testing.T) {
	var dsCalls atomic.Int32
	dsServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		dsCalls.Add(1)
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte(`{"error":{"message":"invalid api key"}}`))
	}))
	defer dsServer.Close()

	openaiServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"{\"findings\":[]}"}}]}`))
	}))
	defer openaiServer.Close()

	t.Setenv("GOOSEYARD_DEEPSEEK_BASE_URL", dsServer.URL+"/v1")
	t.Setenv("GOOSEYARD_OPENAI_BASE_URL", openaiServer.URL+"/v1")

	resp, err := Execute(context.Background(), Request{
		Provider: "deepseek",
		APIKey:   "bad-ds-key",
		Model:    "deepseek-chat",
		Prompt:   `Audit the following Gno code. Return {"findings":[]}`,
		FallbackProviders: []llm.ProviderFallback{
			{Provider: "openai", APIKey: "good-oa-key", Model: "gpt-4o", Label: "ChatGPT"},
		},
	})
	if err != nil {
		t.Fatalf("expected auth error on primary to switch to backup provider, got err=%v", err)
	}
	if dsCalls.Load() != 1 {
		t.Fatalf("expected auth failure to skip deepseek-reasoner and advance immediately (1 call), got %d", dsCalls.Load())
	}
	if resp.SwitchedProvider != "openai" || resp.SwitchedModel != "gpt-4o" || resp.SwitchNotice == "" {
		t.Fatalf("expected switch metadata on response, got %+v", resp)
	}

	disabled := false
	_, err = Execute(context.Background(), Request{
		Provider:   "deepseek",
		APIKey:     "bad-ds-key",
		Model:      "deepseek-chat",
		Prompt:     `Audit the following Gno code. Return {"findings":[]}`,
		AutoSwitch: &disabled,
		FallbackProviders: []llm.ProviderFallback{
			{Provider: "openai", APIKey: "good-oa-key", Model: "gpt-4o"},
		},
	})
	if err == nil {
		t.Fatalf("expected failure when auto_switch is disabled")
	}
}
