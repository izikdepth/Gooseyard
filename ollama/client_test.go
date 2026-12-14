package ollama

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

func TestNewProviderKeylessAndStripsV1(t *testing.T) {
	p, err := NewProvider("", "", "http://localhost:11434/v1")
	if err != nil {
		t.Fatalf("Ollama should allow empty key: %v", err)
	}
	if p.BaseURL != "http://localhost:11434" || p.Name() != DefaultModel {
		t.Fatalf("unexpected Ollama config: %#v", p)
	}
}

func TestStreamTextNDJSONAndAutoDiscoverInstalledLocalModel(t *testing.T) {
	var seenPaths []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seenPaths = append(seenPaths, r.URL.Path)
		if r.Method == http.MethodGet && r.URL.Path == "/api/tags" {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"models":[{"name":"nomic-embed-text:latest"},{"name":"llama3.2:latest"}]}`))
			return
		}
		if r.URL.Path == "/api/chat" {
			var req ollamaChatRequest
			if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
				t.Fatal(err)
			}
			if req.Model == DefaultModel {
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusNotFound)
				_, _ = w.Write([]byte(`{"error":"model \"qwen2.5-coder:7b\" not found, try pulling it first"}`))
				return
			}
			if req.Model != "llama3.2:latest" {
				t.Fatalf("expected discovered local model llama3.2:latest, got %q", req.Model)
			}
			w.Header().Set("Content-Type", "application/x-ndjson")
			fmt.Fprint(w, "{\"message\":{\"role\":\"assistant\",\"thinking\":\"hidden\",\"content\":\"package \"},\"done\":false}\n")
			fmt.Fprint(w, "{\"message\":{\"role\":\"assistant\",\"content\":\"counter\"},\"done\":true}\n")
			return
		}
		w.WriteHeader(http.StatusNotFound)
	}))
	defer srv.Close()

	p, err := NewProvider("", "", srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	var streamed strings.Builder
	out, err := p.StreamText(context.Background(), "prompt", func(chunk string) error {
		streamed.WriteString(chunk)
		return nil
	})
	if err != nil {
		t.Fatalf("expected Ollama local discovery to succeed, got %v", err)
	}
	if out != "package counter" || streamed.String() != "package counter" {
		t.Fatalf("unexpected NDJSON output: out=%q streamed=%q", out, streamed.String())
	}
	_ = seenPaths
}

func TestOllamaEmptyLocalModelsReturnsPullHint(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/tags" {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"models":[]}`))
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusNotFound)
		_, _ = w.Write([]byte(`{"error":"model \"qwen2.5-coder:7b\" not found"}`))
	}))
	defer srv.Close()

	p, _ := NewProvider("", "", srv.URL)
	_, err := p.Complete(context.Background(), "hello")
	if err == nil || !strings.Contains(err.Error(), "ollama pull") {
		t.Fatalf("expected actionable ollama pull hint, got %v", err)
	}
}

func TestOllamaChatObjectToolArguments(t *testing.T) {
	turn := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		turn++
		w.Header().Set("Content-Type", "application/json")
		if turn == 1 {
			_, _ = w.Write([]byte(`{"message":{"role":"assistant","tool_calls":[{"id":"call_1","type":"function","function":{"name":"gno_info","arguments":{"network":"onyx-1"}}}]},"done":true}`))
			return
		}
		_, _ = w.Write([]byte(`{"message":{"role":"assistant","content":"tool completed"},"done":true}`))
	}))
	defer srv.Close()

	p, _ := NewProvider("", "llama3.2:latest", srv.URL)
	out, err := p.Chat(context.Background(), "check gno", []llm.Tool{{Name: "gno_info"}}, nil, 3)
	if err != nil || out != "tool completed" {
		t.Fatalf("expected Ollama Chat object tool_calls to succeed, got out=%q err=%v", out, err)
	}
}

func TestOllamaFastModeThinkFallbackAndToolSanitization(t *testing.T) {
	var seenThink []any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		if v, ok := body["think"]; ok {
			seenThink = append(seenThink, v)
			w.WriteHeader(http.StatusBadRequest)
			_, _ = w.Write([]byte(`{"error":"registry model does not support think"}`))
			return
		}
		seenThink = append(seenThink, nil)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"message":{"role":"assistant","content":"fast ollama ok"},"done":true}`))
	}))
	defer srv.Close()

	p, err := NewProvider("", "qwen3:8b", srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	p.FastMode = true

	converted := p.ConvertTools([]llm.Tool{{
		Name: "gno_info",
		InputSchema: map[string]any{
			"$schema":              "https://json-schema.org/draft/2020-12/schema",
			"type":                 "object",
			"additionalProperties": false,
		},
	}}).([]ollamaTool)
	params := converted[0].Function.Parameters.(map[string]any)
	if _, has := params["$schema"]; has {
		t.Fatalf("expected sanitized Ollama tool schema without $schema")
	}

	out, err := p.Complete(context.Background(), "hello")
	if err != nil || out != "fast ollama ok" {
		t.Fatalf("expected Ollama FastMode retry to succeed, got %q err=%v", out, err)
	}
	if len(seenThink) != 2 || seenThink[0] != false || seenThink[1] != nil {
		t.Fatalf("expected think=false followed by nil retry, got %#v", seenThink)
	}
}
