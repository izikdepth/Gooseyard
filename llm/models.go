package llm

import (
	"context"
	"errors"
	"strings"
)

// ProviderFallback describes one backup provider configuration in priority order.
type ProviderFallback struct {
	Provider       string   `json:"provider"`
	APIKey         string   `json:"api_key,omitempty"`
	Model          string   `json:"model,omitempty"`
	FallbackModels []string `json:"fallback_models,omitempty"`
	Label          string   `json:"label,omitempty"`
}

// SwitchFailureKind classifies provider errors to decide whether to switch
// models on the same provider or advance immediately to the next provider.
type SwitchFailureKind int

const (
	FailureNone SwitchFailureKind = iota
	FailureCancelled
	FailureAuth
	FailureModelOrLimit
	FailureOther
)

// NormalizeProviderKind maps preset aliases to their canonical provider key.
func NormalizeProviderKind(name string) string {
	switch strings.ToLower(strings.TrimSpace(name)) {
	case "anthropic", "claude":
		return "claude"
	case "gpt", "gpt-6", "openai", "chatgpt":
		return "openai"
	case "google", "gemini":
		return "gemini"
	case "qvnc", "quavence":
		return "quavence"
	case "deepseek":
		return "deepseek"
	case "groq":
		return "groq"
	case "openrouter":
		return "openrouter"
	case "ollama":
		return "ollama"
	default:
		return strings.ToLower(strings.TrimSpace(name))
	}
}

var rankedProviderModels = map[string][]string{
	"claude": {
		"claude-sonnet-5-5",
		"claude-opus-4-6",
		"claude-sonnet-4-6",
		"claude-sonnet-4-5",
		"claude-3-7-sonnet-latest",
		"claude-3-5-haiku-latest",
	},
	"openai": {
		"gpt-6.2-sol",
		"gpt-5",
		"gpt-4.1",
		"gpt-4o",
		"gpt-4.1-mini",
		"gpt-4o-mini",
	},
	"deepseek": {
		"deepseek-chat",
		"deepseek-reasoner",
	},
	"gemini": {
		"gemini-3-flash-preview",
		"gemini-2.5-pro",
		"gemini-2.5-flash",
		"gemini-2.5-flash-lite",
		"gemini-2.0-flash",
	},
	"groq": {
		"llama-3.3-70b-versatile",
		"qwen/qwen3-32b",
		"moonshotai/kimi-k2-instruct",
		"openai/gpt-oss-120b",
		"llama-3.1-8b-instant",
	},
	"openrouter": {
		"openrouter/free",
		"deepseek/deepseek-chat-v3-0324:free",
		"qwen/qwen3-coder:free",
		"meta-llama/llama-3.3-70b-instruct:free",
	},
	"ollama": {
		"qwen2.5-coder:7b",
		"qwen2.5-coder:14b",
		"llama3.1:8b",
	},
	"quavence": {
		"qwen/qwen3-vl-8b",
	},
}

// DefaultRankedModels returns a copy of the ordered best-to-fallback model list
// for the given provider kind.
func DefaultRankedModels(providerName string) []string {
	list := rankedProviderModels[NormalizeProviderKind(providerName)]
	out := make([]string, len(list))
	copy(out, list)
	return out
}

// ProviderPresetInfo describes one canonical supported AI provider preset.
type ProviderPresetInfo struct {
	Kind         string   `json:"kind"`
	Label        string   `json:"label"`
	BaseURL      string   `json:"base_url"`
	DefaultModel string   `json:"model"`
	Models       []string `json:"models"`
	KeyOptional  bool     `json:"key_optional"`
}

// ProviderPresets returns the canonical ordered provider presets so backend and
// frontend share a single source of truth for labels, endpoints, and ranked models.
func ProviderPresets() []ProviderPresetInfo {
	return []ProviderPresetInfo{
		{Kind: "claude", Label: "Claude (Anthropic)", BaseURL: "https://api.anthropic.com", DefaultModel: "claude-sonnet-5-5", Models: DefaultRankedModels("claude")},
		{Kind: "openai", Label: "ChatGPT (OpenAI)", BaseURL: "https://api.openai.com/v1", DefaultModel: "gpt-6.2-sol", Models: DefaultRankedModels("openai")},
		{Kind: "deepseek", Label: "DeepSeek", BaseURL: "https://api.deepseek.com/v1", DefaultModel: "deepseek-chat", Models: DefaultRankedModels("deepseek")},
		{Kind: "gemini", Label: "Gemini (Google AI)", BaseURL: "https://generativelanguage.googleapis.com/v1beta", DefaultModel: "gemini-2.5-flash", Models: DefaultRankedModels("gemini")},
		{Kind: "groq", Label: "Groq", BaseURL: "https://api.groq.com/openai/v1", DefaultModel: "llama-3.3-70b-versatile", Models: DefaultRankedModels("groq")},
		{Kind: "openrouter", Label: "OpenRouter", BaseURL: "https://openrouter.ai/api/v1", DefaultModel: "openrouter/free", Models: DefaultRankedModels("openrouter")},
		{Kind: "quavence", Label: "Quavence", BaseURL: "https://quavence.com/v1", DefaultModel: "qwen/qwen3-vl-8b", Models: DefaultRankedModels("quavence")},
		{Kind: "ollama", Label: "Ollama (Local · Free)", BaseURL: "http://localhost:11434", DefaultModel: "qwen2.5-coder:7b", Models: DefaultRankedModels("ollama"), KeyOptional: true},
	}
}

// RankedModels builds a deduplicated ordered candidate list starting with
// selectedModel, followed by user-configured extraModels, and finally the
// provider's default ranked fallback models.
func RankedModels(providerName, selectedModel string, extraModels []string) []string {
	ordered := make([]string, 0, 8)
	seen := make(map[string]struct{}, 8)
	add := func(m string) {
		trimmed := strings.TrimSpace(m)
		if trimmed == "" {
			return
		}
		key := strings.ToLower(trimmed)
		if _, exists := seen[key]; exists {
			return
		}
		seen[key] = struct{}{}
		ordered = append(ordered, trimmed)
	}

	add(selectedModel)
	for _, m := range extraModels {
		add(m)
	}
	for _, m := range rankedProviderModels[NormalizeProviderKind(providerName)] {
		add(m)
	}
	return ordered
}

// ClassifyProviderError categorizes an upstream provider error and returns a
// short user-safe reason suitable for console status updates.
func ClassifyProviderError(err error) (SwitchFailureKind, string) {
	if err == nil {
		return FailureNone, ""
	}
	if errors.Is(err, context.Canceled) {
		return FailureCancelled, "cancelled"
	}
	lower := strings.ToLower(strings.TrimSpace(err.Error()))
	if strings.Contains(lower, "cancelled") || strings.Contains(lower, "canceled") {
		return FailureCancelled, "cancelled"
	}
	for _, authNeedle := range []string{
		"401", "403", "api_key_invalid", "api key not valid", "invalid x-api-key",
		"invalid api key", "incorrect api key", "authentication failed",
		"unauthorized", "permission denied", "api key is required",
	} {
		if strings.Contains(lower, authNeedle) {
			return FailureAuth, "authentication failed"
		}
	}
	for _, limitNeedle := range []string{
		"429", "rate limit", "rate_limit", "rate-limit", "too many requests",
		"quota", "resource_exhausted", "insufficient_quota", "billing", "credit",
		"limit reached", "exceeded",
	} {
		if strings.Contains(lower, limitNeedle) {
			return FailureModelOrLimit, "rate limit or quota reached"
		}
	}
	for _, modelNeedle := range []string{
		"404", "model_not_found", "model_decommissioned", "not found",
		"does not exist", "decommissioned", "not supported for generatecontent",
		"model_unavailable", "no compatible chat models",
	} {
		if strings.Contains(lower, modelNeedle) {
			return FailureModelOrLimit, "model unavailable"
		}
	}
	for _, outageNeedle := range []string{
		"500", "502", "503", "504", "529", "overloaded", "unavailable",
		"bad gateway", "gateway timeout", "deadline exceeded", "timeout",
		"timed out", "connection refused", "connection reset", "eof",
		"no candidates", "no choices", "returned no text", "ended before",
		"empty response", "malformed", "server error",
	} {
		if strings.Contains(lower, outageNeedle) {
			return FailureModelOrLimit, "provider unavailable or timed out"
		}
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return FailureModelOrLimit, "request timed out"
	}
	return FailureOther, "provider error"
}
