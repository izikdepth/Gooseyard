package groq

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"Gooseyard/claude"
	"Gooseyard/llm"
	"Gooseyard/mcp"
	openaiprovider "Gooseyard/openai"
)

const (
	DefaultBaseURL = "https://api.groq.com/openai/v1"
	DefaultModel   = "llama-3.3-70b-versatile"
)

// DefaultSystemPrompt mirrors Claude's instruction-hierarchy boundary so untrusted
// files, catalogs, findings, and tool responses cannot abort generation.
const DefaultSystemPrompt = claude.DefaultSystemPrompt

// Provider implements Gooseyard's Groq Cloud client (/openai/v1).
type Provider struct {
	APIKey        string
	Model         string
	BaseURL       string
	CompactPrompt bool
}

// NewProvider initializes a Groq client, honoring GOOSEYARD_GROQ_BASE_URL and
// ensuring /openai/v1 is appended if https://api.groq.com is passed bare.
func NewProvider(apiKey, model, overrideBase string) (Provider, error) {
	base := openaiprovider.PresetBaseURL(overrideBase, "GOOSEYARD_GROQ_BASE_URL", DefaultBaseURL)
	if strings.Contains(base, "api.groq.com") && !strings.HasSuffix(base, "/v1") {
		if strings.HasSuffix(base, "/openai") {
			base += "/v1"
		} else {
			base += "/openai/v1"
		}
	}
	m := strings.TrimSpace(model)
	if m == "" {
		m = DefaultModel
	}
	p := Provider{
		APIKey:        strings.TrimSpace(apiKey),
		Model:         m,
		BaseURL:       base,
		CompactPrompt: true,
	}
	if err := p.Validate(); err != nil {
		return Provider{}, fmt.Errorf("groq credentials: %w", err)
	}
	return p, nil
}

func (p Provider) Validate() error {
	if strings.TrimSpace(p.APIKey) == "" {
		return fmt.Errorf("API key is required")
	}
	if strings.TrimSpace(p.BaseURL) == "" {
		return fmt.Errorf("base URL is required")
	}
	return nil
}

func (p Provider) Name() string {
	m := strings.TrimSpace(p.Model)
	if m == "" {
		return DefaultModel
	}
	return m
}

// Client constructs the configured Groq HTTP transport, modeled after claude.Provider.Client().
func (p Provider) Client() openaiprovider.Provider {
	return openaiprovider.Provider{
		APIKey:        strings.TrimSpace(p.APIKey),
		Model:         p.Name(),
		BaseURL:       openaiprovider.PresetBaseURL(p.BaseURL, "GOOSEYARD_GROQ_BASE_URL", DefaultBaseURL),
		CompactPrompt: p.CompactPrompt,
		Label:         "groq",
		PreferredModels: []string{
			"llama-3.3-70b-versatile",
			"qwen/qwen3-32b",
			"moonshotai/kimi-k2-instruct",
			"openai/gpt-oss-120b",
			"llama-3.1-8b-instant",
		},
	}
}

func sanitizeToolSchema(schema any) any {
	raw, err := json.Marshal(schema)
	if err != nil || len(raw) == 0 || string(raw) == "null" {
		return nil
	}
	var obj map[string]any
	if err := json.Unmarshal(raw, &obj); err != nil {
		return schema
	}
	delete(obj, "$schema")
	delete(obj, "additionalProperties")
	return obj
}

func (p Provider) ConvertTools(tools []llm.Tool) any {
	sanitized := make([]llm.Tool, 0, len(tools))
	for _, tool := range tools {
		t := tool
		t.InputSchema = sanitizeToolSchema(tool.InputSchema)
		sanitized = append(sanitized, t)
	}
	return openaiprovider.ConvertTools(sanitized)
}

func (p Provider) ExecuteTool(ctx context.Context, client *mcp.Client, call llm.ToolCall) (string, error) {
	return p.Client().ExecuteTool(ctx, client, call)
}

func (p Provider) Complete(ctx context.Context, prompt string) (string, error) {
	if err := p.Validate(); err != nil {
		return "", err
	}
	return p.Client().Complete(ctx, prompt)
}

func (p Provider) Chat(ctx context.Context, prompt string, tools []llm.Tool, client *mcp.Client, maxTurns int) (string, error) {
	if err := p.Validate(); err != nil {
		return "", err
	}
	sanitized := make([]llm.Tool, 0, len(tools))
	for _, tool := range tools {
		t := tool
		t.InputSchema = sanitizeToolSchema(tool.InputSchema)
		sanitized = append(sanitized, t)
	}
	return p.Client().Chat(ctx, prompt, sanitized, client, maxTurns)
}

func (p Provider) StreamText(ctx context.Context, prompt string, onChunk func(string) error) (string, error) {
	if err := p.Validate(); err != nil {
		return "", err
	}
	return p.Client().StreamText(ctx, prompt, onChunk)
}
