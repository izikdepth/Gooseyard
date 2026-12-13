package claude

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestClaudeStreamTextAutoDiscoversOn404AndAppliesFastModeMaxTokens(t *testing.T) {
	var seenModels []string
	var seenMaxTokens []float64

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet && strings.HasSuffix(r.URL.Path, "/v1/models") {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"data":[{"id":"claude-haiku-4-5"},{"id":"claude-sonnet-4-5"}]}`))
			return
		}
		var req map[string]any
		_ = json.NewDecoder(r.Body).Decode(&req)
		model, _ := req["model"].(string)
		seenModels = append(seenModels, model)
		if mt, ok := req["max_tokens"].(float64); ok {
			seenMaxTokens = append(seenMaxTokens, mt)
		}
		if model == "claude-missing-model" {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"type":"error","error":{"type":"not_found_error","message":"model: claude-missing-model"}}`))
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"id\":\"msg_1\",\"type\":\"message\",\"role\":\"assistant\",\"model\":\""+model+"\",\"content\":[],\"stop_reason\":null,\"usage\":{\"input_tokens\":10,\"output_tokens\":1}}}\n\n")
		fmt.Fprint(w, "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"text\",\"text\":\"\"}}\n\n")
		fmt.Fprint(w, "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"claude ok\"}}\n\n")
		fmt.Fprint(w, "event: content_block_stop\ndata: {\"type\":\"content_block_stop\",\"index\":0}\n\n")
		fmt.Fprint(w, "event: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\",\"stop_sequence\":null},\"usage\":{\"output_tokens\":2}}\n\n")
		fmt.Fprint(w, "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n")
	}))
	defer srv.Close()

	t.Setenv("GOOSEYARD_ANTHROPIC_BASE_URL", srv.URL)

	p := Provider{APIKey: "sk-ant-test-key", Model: "claude-missing-model", FastMode: true}
	var streamed strings.Builder
	out, err := p.StreamText(context.Background(), "hello", func(chunk string) error {
		streamed.WriteString(chunk)
		return nil
	})
	if err != nil || out != "claude ok" || streamed.String() != "claude ok" {
		t.Fatalf("expected Claude 404 model discovery stream to succeed, got out=%q streamed=%q err=%v", out, streamed.String(), err)
	}
	if len(seenModels) != 2 || seenModels[0] != "claude-missing-model" || seenModels[1] != "claude-sonnet-4-5" {
		t.Fatalf("expected fallback from missing model to claude-sonnet-4-5, got %#v", seenModels)
	}
	if len(seenMaxTokens) == 0 || seenMaxTokens[len(seenMaxTokens)-1] != 4096 {
		t.Fatalf("expected FastMode MaxTokens 4096, got %#v", seenMaxTokens)
	}
	if p.EffectiveModel() != "claude-sonnet-4-5" {
		t.Fatalf("expected resolved model cached, got %q", p.EffectiveModel())
	}
}
