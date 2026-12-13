package gemini

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"Gooseyard/llm"
)

func TestNewProviderStripsOpenAISuffixAndModelsPrefix(t *testing.T) {
	p, err := NewProvider("gem-test", "models/gemini-2.5-flash", "https://generativelanguage.googleapis.com/v1beta/openai/")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if p.BaseURL != "https://generativelanguage.googleapis.com/v1beta" {
		t.Fatalf("expected /openai stripped, got %q", p.BaseURL)
	}
	if p.Name() != "gemini-2.5-flash" {
		t.Fatalf("expected models/ prefix stripped, got %q", p.Name())
	}
	if _, err := NewProvider("", "", ""); err == nil {
		t.Fatal("expected missing API key to fail")
	}
}

func TestStreamTextNativeV1BetaSkipsThoughtsAndHandlesEOF(t *testing.T) {
	var seenAPIKey, seenPath, seenAlt string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seenAPIKey = r.Header.Get("X-goog-api-key")
		seenPath = r.URL.Path
		seenAlt = r.URL.Query().Get("alt")
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, "data: {\"candidates\":[{\"content\":{\"role\":\"model\",\"parts\":[{\"thought\":true,\"text\":\"internal reasoning\"}]}}]}\n\n")
		fmt.Fprint(w, "data: {\"candidates\":[{\"content\":{\"role\":\"model\",\"parts\":[{\"text\":\"package vault\\n\"}]}}]}\n\n")
		fmt.Fprint(w, "data: {\"candidates\":[{\"content\":{\"role\":\"model\",\"parts\":[{\"text\":\"func Ok() {}\"}]},\"finishReason\":\"STOP\"}]}")
	}))
	defer srv.Close()

	p, err := NewProvider("gem-live-key", "gemini-2.5-flash", srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	var streamed strings.Builder
	full, err := p.StreamText(context.Background(), "hello", func(chunk string) error {
		streamed.WriteString(chunk)
		return nil
	})
	if err != nil {
		t.Fatalf("StreamText failed: %v", err)
	}
	if seenAPIKey != "gem-live-key" || seenAlt != "sse" || !strings.HasSuffix(seenPath, "/models/gemini-2.5-flash:streamGenerateContent") {
		t.Fatalf("unexpected request metadata: key=%q path=%q alt=%q", seenAPIKey, seenPath, seenAlt)
	}
	if full != "package vault\nfunc Ok() {}" || streamed.String() != full {
		t.Fatalf("expected thought parts skipped and EOF flushed, got full=%q streamed=%q", full, streamed.String())
	}
}

func TestHTTP404ArrayErrorAutoDiscoversModelAndRetries(t *testing.T) {
	var requestedModels []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet && r.URL.Path == "/models" {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"models":[{"name":"models/text-embedding-004","supportedGenerationMethods":["embedContent"]},{"name":"models/gemini-3.8-flash","supportedGenerationMethods":["generateContent"]}]}`))
			return
		}
		requestedModels = append(requestedModels, r.URL.Path)
		if strings.Contains(r.URL.Path, "gemini-2.5-flash:") {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`[{"error":{"code":404,"message":"models/gemini-2.5-flash is not found for API version v1beta","status":"NOT_FOUND"}}]`))
			return
		}
		if strings.HasSuffix(r.URL.Path, "/models/gemini-3.8-flash:streamGenerateContent") {
			w.Header().Set("Content-Type", "text/event-stream")
			fmt.Fprint(w, "data: {\"candidates\":[{\"content\":{\"role\":\"model\",\"parts\":[{\"text\":\"discovered ok\"}]},\"finishReason\":\"STOP\"}]}\n\n")
			return
		}
		w.WriteHeader(http.StatusBadRequest)
	}))
	defer srv.Close()

	p, err := NewProvider("gem-rotate-key", "gemini-2.5-flash", srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	out, err := p.StreamText(context.Background(), "prompt", func(string) error { return nil })
	if err != nil {
		t.Fatalf("expected 404 model auto-discovery to recover, got err=%v", err)
	}
	if out != "discovered ok" {
		t.Fatalf("unexpected output: %q", out)
	}
	if len(requestedModels) != 2 {
		t.Fatalf("expected 404 attempt + retry, got %#v", requestedModels)
	}
}

func TestChatMultiTurnToolLoopPreservesThoughtSignature(t *testing.T) {
	turn := 0
	var secondReqBody generateContentRequest
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		turn++
		w.Header().Set("Content-Type", "application/json")
		if turn == 1 {
			_, _ = w.Write([]byte(`{"candidates":[{"content":{"role":"model","parts":[{"thoughtSignature":"sig-123","functionCall":{"name":"lookup","args":{"q":"permbook"}}}]}}]}`))
			return
		}
		if err := json.NewDecoder(r.Body).Decode(&secondReqBody); err != nil {
			t.Fatalf("decode turn 2 body: %v", err)
		}
		_, _ = w.Write([]byte(`{"candidates":[{"content":{"role":"model","parts":[{"text":"final answer"}]}}]}`))
	}))
	defer srv.Close()

	p, err := NewProvider("gem-chat-key", "gemini-2.0-flash", srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	tools := []llm.Tool{{
		Name:        "lookup",
		Description: "Look up asset",
		InputSchema: map[string]any{"$schema": "http://json-schema.org/draft-07/schema#", "type": "object", "additionalProperties": false},
	}}
	out, err := p.Chat(context.Background(), "use lookup", tools, nil, 4)
	if err != nil || out != "final answer" {
		t.Fatalf("expected Chat to succeed, got out=%q err=%v", out, err)
	}
	if len(secondReqBody.Contents) < 3 || len(secondReqBody.Contents[1].Parts) == 0 || secondReqBody.Contents[1].Parts[0].ThoughtSignature != "sig-123" {
		t.Fatalf("expected thoughtSignature preserved across tool turn, got %#v", secondReqBody.Contents)
	}
}

func TestStripUnsupportedSchemaKeysNormalizesTypeArrays(t *testing.T) {
	schema := map[string]any{
		"type": "object",
		"properties": map[string]any{
			"args": map[string]any{
				"type": "array",
				"items": map[string]any{
					"type": []any{"string", "number", "boolean"},
				},
			},
			"files": map[string]any{
				"type":                 "object",
				"additionalProperties": map[string]any{"type": "string"},
			},
		},
	}
	cleaned, ok := stripUnsupportedSchemaKeys(schema).(map[string]any)
	if !ok {
		t.Fatalf("expected map output, got %T", cleaned)
	}
	props := cleaned["properties"].(map[string]any)
	items := props["args"].(map[string]any)["items"].(map[string]any)
	if items["type"] != "string" {
		t.Fatalf("expected array type normalized to string, got %#v", items["type"])
	}
	filesProp := props["files"].(map[string]any)
	if _, exists := filesProp["additionalProperties"]; exists {
		t.Fatalf("expected additionalProperties stripped from Gemini schema")
	}
}

func TestBuildGenConfigFastModeSetsThinkingBudget(t *testing.T) {
	p := Provider{APIKey: "fake", Model: "gemini-2.5-flash", FastMode: true}
	cfg := p.buildGenConfig("gemini-2.5-flash")
	if cfg.ThinkingConfig == nil || cfg.ThinkingConfig.ThinkingBudget == nil || *cfg.ThinkingConfig.ThinkingBudget != 0 {
		t.Fatalf("expected thinkingBudget=0 for 2.5-flash in FastMode, got %#v", cfg.ThinkingConfig)
	}
	proCfg := p.buildGenConfig("gemini-2.5-pro")
	if proCfg.ThinkingConfig == nil || proCfg.ThinkingConfig.ThinkingBudget == nil || *proCfg.ThinkingConfig.ThinkingBudget != 512 {
		t.Fatalf("expected thinkingBudget=512 for 2.5-pro in FastMode, got %#v", proCfg.ThinkingConfig)
	}
	stdCfg := (Provider{APIKey: "fake", Model: "gemini-2.5-flash", FastMode: false}).buildGenConfig("gemini-2.5-flash")
	if stdCfg.ThinkingConfig != nil {
		t.Fatalf("expected nil ThinkingConfig when FastMode=false")
	}
}
