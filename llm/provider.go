package llm

import (
	"context"
	"fmt"
	"strings"

	"Gooseyard/mcp"
)

// Tool describes a callable tool in a provider-agnostic format.
type Tool struct {
	Name        string
	Description string
	InputSchema any
}

// ToolCall represents a model-requested tool invocation from any provider.
type ToolCall struct {
	ID    string
	Name  string
	Input map[string]any
}

// ProviderConfig contains provider and credential choices selected by the user.
type ProviderConfig struct {
	Name   string
	APIKey string
	Model  string
}

func (c ProviderConfig) NormalizedName() string {
	return strings.ToLower(strings.TrimSpace(c.Name))
}

func (c ProviderConfig) normalizedName() string {
	return c.NormalizedName()
}

// AllowsEmptyAPIKey reports whether the provider operates locally without a key.
func AllowsEmptyAPIKey(name string) bool {
	return strings.ToLower(strings.TrimSpace(name)) == "ollama"
}

func (c ProviderConfig) Validate() error {
	name := strings.TrimSpace(c.Name)
	if name == "" {
		return fmt.Errorf("provider is required")
	}
	if strings.TrimSpace(c.APIKey) == "" && !AllowsEmptyAPIKey(name) {
		return fmt.Errorf("%s API key is required", name)
	}
	return nil
}

// Provider abstracts the model-specific behavior needed by the shared orchestration loop.
// Implementations can be Claude, OpenAI, Gemini, Quavence, etc
type Provider interface {
	Name() string
	ConvertTools([]Tool) any
	ExecuteTool(context.Context, *mcp.Client, ToolCall) (string, error)
}
