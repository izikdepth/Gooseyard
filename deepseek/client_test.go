package deepseek

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestNewProviderNormalizesV1AndDefaults(t *testing.T) {
	p, err := NewProvider("ds-key", "", "https://api.deepseek.com")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if p.BaseURL != "https://api.deepseek.com/v1" || p.Name() != DefaultModel {
		t.Fatalf("unexpected provider config: %#v", p)
	}
	if _, err := NewProvider("", "", ""); err == nil {
		t.Fatal("expected error without API key")
	}
}

func TestStreamTextIgnoresReasoningContentAndFallsBackOn404(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet && r.URL.Path == "/models" {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"data":[{"id":"deepseek-chat"}]}`))
			return
		}
		if r.URL.Path == "/chat/completions" {
			w.Header().Set("Content-Type", "text/event-stream")
			fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"thinking...\"}}]}\n\n")
			fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"package vault\"},\"finish_reason\":\"stop\"}]}\n\n")
			fmt.Fprint(w, "data: [DONE]\n\n")
			return
		}
		w.WriteHeader(http.StatusNotFound)
	}))
	defer srv.Close()

	p, err := NewProvider("ds-live", "", srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	var streamed strings.Builder
	out, err := p.StreamText(context.Background(), "prompt", func(chunk string) error {
		streamed.WriteString(chunk)
		return nil
	})
	if err != nil || out != "package vault" || streamed.String() != "package vault" {
		t.Fatalf("unexpected DeepSeek stream output: out=%q streamed=%q err=%v", out, streamed.String(), err)
	}
}

func TestCompleteReturnsDecodedJSONText(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"choices":[{"message":{"role":"assistant","content":"{\"ok\":true}","reasoning_content":"hidden"}}]}`))
	}))
	defer srv.Close()

	p, err := NewProvider("ds-live", "deepseek-reasoner", srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	out, err := p.Complete(context.Background(), "hi")
	if err != nil || out != `{"ok":true}` {
		t.Fatalf("unexpected Complete result: out=%q err=%v", out, err)
	}
}
