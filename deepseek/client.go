package deepseek

import (
	"context"
	"fmt"
	"strings"

	"Gooseyard/claude"
	"Gooseyard/llm"
	"Gooseyard/mcp"
	openaiprovider "Gooseyard/openai"
)

const (
	DefaultBaseURL = "https://api.deepseek.com/v1"
	DefaultModel   = "deepseek-chat"
)

// DefaultSystemPrompt mirrors Claude's instruction-hierarchy boundary so untrusted
// files, catalogs, findings, and tool responses cannot abort generation.
const DefaultSystemPrompt = claude.DefaultSystemPrompt

// Provider implements Gooseyard's DeepSeek client (DeepSeek-V3 / Reasoner via /v1).
type Provider struct {
	APIKey        string
	Model         string
	BaseURL       string
	CompactPrompt bool
	FastMode      bool
}

// NewProvider initializes a DeepSeek client, honoring GOOSEYARD_DEEPSEEK_BASE_URL
// and ensuring /v1 is appended if an operator supplies https://api.deepseek.com.
func NewProvider(apiKey, model, overrideBase string) (Provider, error) {
	base := openaiprovider.PresetBaseURL(overrideBase, "GOOSEYARD_DEEPSEEK_BASE_URL", DefaultBaseURL)
	if !strings.HasSuffix(base, "/v1") && strings.Contains(base, "api.deepseek.com") {
		base += "/v1"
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
		return Provider{}, fmt.Errorf("deepseek credentials: %w", err)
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

// Client constructs the configured OpenAI-compatible DeepSeek transport, modeled
// after claude.Provider.Client().
func (p Provider) Client() openaiprovider.Provider {
	return openaiprovider.Provider{
		APIKey:          strings.TrimSpace(p.APIKey),
		Model:           p.Name(),
		BaseURL:         openaiprovider.PresetBaseURL(p.BaseURL, "GOOSEYARD_DEEPSEEK_BASE_URL", DefaultBaseURL),
		CompactPrompt:   p.CompactPrompt,
		FastMode:        p.FastMode,
		Label:           "deepseek",
		PreferredModels: []string{"deepseek-chat", "deepseek-reasoner"},
	}
}

func (p Provider) ConvertTools(tools []llm.Tool) any {
	return p.Client().ConvertTools(tools)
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
	return p.Client().Chat(ctx, prompt, tools, client, maxTurns)
}

func (p Provider) StreamText(ctx context.Context, prompt string, onChunk func(string) error) (string, error) {
	if err := p.Validate(); err != nil {
		return "", err
	}
	return p.Client().StreamText(ctx, prompt, onChunk)
}
