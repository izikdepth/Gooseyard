package groq

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"Gooseyard/llm"
)

func TestNewProviderAndSchemaSanitization(t *testing.T) {
	p, err := NewProvider("gsk-test", "", "https://api.groq.com")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if p.BaseURL != "https://api.groq.com/openai/v1" || p.Name() != DefaultModel {
		t.Fatalf("unexpected Groq config: %#v", p)
	}
	if _, err := NewProvider("", "", ""); err == nil {
		t.Fatal("expected error without API key")
	}

	converted := p.ConvertTools([]llm.Tool{{
		Name:        "search",
		Description: "Search",
		InputSchema: map[string]any{"$schema": "draft-07", "additionalProperties": false, "type": "object"},
	}})
	if converted == nil {
		t.Fatal("expected converted tools")
	}
}

func TestGroqStreamDecommissionedModelFallback(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet && r.URL.Path == "/models" {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"data":[{"id":"whisper-large-v3"},{"id":"llama-3.3-70b-versatile"}]}`))
			return
		}
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		if body["model"] == "old-llama" {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusBadRequest)
			_, _ = w.Write([]byte(`{"error":{"message":"The model 'old-llama' has been decommissioned","code":"model_decommissioned"}}`))
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"groq ready\"},\"finish_reason\":\"stop\"}]}\n\n")
		fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	defer srv.Close()

	p, err := NewProvider("gsk-live", "old-llama", srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	out, err := p.StreamText(context.Background(), "prompt", func(string) error { return nil })
	if err != nil || out != "groq ready" {
		t.Fatalf("expected Groq decommissioned fallback to recover, got out=%q err=%v", out, err)
	}
}
