package llm

import (
	"context"
	"errors"
	"reflect"
	"testing"
)

func TestRankedModelsPreservesPriorityOrderAndDeduplicates(t *testing.T) {
	got := RankedModels("deepseek", "deepseek-reasoner", []string{"deepseek-chat", "DEEPSEEK-REASONER"})
	want := []string{"deepseek-reasoner", "deepseek-chat"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("unexpected deepseek ranked models: got %v, want %v", got, want)
	}

	claudeModels := RankedModels("anthropic", "", []string{"claude-opus-4-6"})
	if len(claudeModels) < 4 || claudeModels[0] != "claude-opus-4-6" || claudeModels[1] != "claude-sonnet-5-5" {
		t.Fatalf("unexpected claude ranked models: %v", claudeModels)
	}

	openaiModels := RankedModels("chatgpt", "gpt-5", nil)
	if len(openaiModels) < 3 || openaiModels[0] != "gpt-5" || openaiModels[1] != "gpt-6.2-sol" {
		t.Fatalf("unexpected openai ranked models: %v", openaiModels)
	}
}

func TestClassifyProviderError(t *testing.T) {
	cases := []struct {
		err  error
		kind SwitchFailureKind
	}{
		{errors.New("HTTP 401 unauthorized: invalid api key"), FailureAuth},
		{errors.New("Gemini API (gemini-2.5-flash): RESOURCE_EXHAUSTED quota exceeded (429)"), FailureModelOrLimit},
		{errors.New("503 service unavailable: overloaded"), FailureModelOrLimit},
		{errors.New("model_not_found: does not exist"), FailureModelOrLimit},
		{context.Canceled, FailureCancelled},
	}
	for _, tc := range cases {
		kind, _ := ClassifyProviderError(tc.err)
		if kind != tc.kind {
			t.Fatalf("ClassifyProviderError(%v) = %v, want %v", tc.err, kind, tc.kind)
		}
	}
}
