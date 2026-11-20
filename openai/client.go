package openai

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"Nubia/llm"
	"Nubia/mcp"
)

const DefaultBaseURL = "https://api.openai.com/v1"
const DefaultModel = "gpt-6"

type Provider struct {
	APIKey  string
	Model   string
	BaseURL string
}

func (p Provider) Name() string {
	model := strings.TrimSpace(p.Model)
	if model == "" {
		return DefaultModel
	}
	return model
}

func (p Provider) endpoint() string {
	base := strings.TrimRight(strings.TrimSpace(p.BaseURL), "/")
	if base == "" {
		base = DefaultBaseURL
	}
	return base + "/chat/completions"
}

func (p Provider) ConvertTools(tools []llm.Tool) any {
	return ConvertTools(tools)
}

func (p Provider) ExecuteTool(ctx context.Context, client *mcp.Client, call llm.ToolCall) (string, error) {
	args := any(map[string]any{})
	if len(call.Input) > 0 {
		args = call.Input
	}
	return client.CallTool(ctx, call.Name, args)
}

type chatRequest struct {
	Model      string        `json:"model"`
	Messages   []chatMessage `json:"messages"`
	Tools      []chatTool    `json:"tools,omitempty"`
	ToolChoice string        `json:"tool_choice,omitempty"`
}

type chatMessage struct {
	Role       string     `json:"role"`
	Content    string     `json:"content,omitempty"`
	ToolCalls  []toolCall `json:"tool_calls,omitempty"`
	ToolCallID string     `json:"tool_call_id,omitempty"`
}

type chatTool struct {
	Type     string       `json:"type"`
	Function toolFunction `json:"function"`
}

type toolFunction struct {
	Name        string `json:"name"`
	Description string `json:"description,omitempty"`
	Parameters  any    `json:"parameters,omitempty"`
}

type toolCall struct {
	ID       string `json:"id"`
	Type     string `json:"type"`
	Function struct {
		Name      string `json:"name"`
		Arguments string `json:"arguments"`
	} `json:"function"`
}

type chatResponse struct {
	Choices []struct {
		Message chatMessage `json:"message"`
	} `json:"choices"`
	Error *struct {
		Message string `json:"message"`
	} `json:"error,omitempty"`
}

func ConvertTools(tools []llm.Tool) []chatTool {
	converted := make([]chatTool, 0, len(tools))
	for _, tool := range tools {
		converted = append(converted, chatTool{
			Type:     "function",
			Function: toolFunction{Name: tool.Name, Description: tool.Description, Parameters: tool.InputSchema},
		})
	}
	return converted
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

func (p Provider) Chat(ctx context.Context, prompt string, tools []llm.Tool, client *mcp.Client, maxTurns int) (string, error) {
	if err := p.Validate(); err != nil {
		return "", err
	}
	messages := []chatMessage{{Role: "user", Content: prompt}}
	providerTools := ConvertTools(tools)

	for turn := 0; turn < maxTurns; turn++ {
		payload := chatRequest{Model: p.Name(), Messages: messages, Tools: providerTools}
		body, err := json.Marshal(payload)
		if err != nil {
			return "", err
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, p.endpoint(), bytes.NewReader(body))
		if err != nil {
			return "", err
		}
		req.Header.Set("Authorization", "Bearer "+p.APIKey)
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Accept", "application/json")

		httpClient := &http.Client{Timeout: 120 * time.Second}
		resp, err := httpClient.Do(req)
		if err != nil {
			return "", fmt.Errorf("call OpenAI-compatible API: %w", err)
		}
		raw, readErr := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
		_ = resp.Body.Close()
		if readErr != nil {
			return "", readErr
		}
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			var apiErr struct {
				Error *struct {
					Message string `json:"message"`
				} `json:"error"`
			}
			if json.Unmarshal(raw, &apiErr) == nil && apiErr.Error != nil {
				return "", fmt.Errorf("OpenAI-compatible API: %s", apiErr.Error.Message)
			}
			return "", fmt.Errorf("OpenAI-compatible API returned %s: %s", resp.Status, strings.TrimSpace(string(raw)))
		}

		var result chatResponse
		if err := json.Unmarshal(raw, &result); err != nil {
			return "", fmt.Errorf("decode OpenAI-compatible response: %w", err)
		}
		if len(result.Choices) == 0 {
			return "", errorsNoChoices()
		}
		message := result.Choices[0].Message
		if len(message.ToolCalls) == 0 {
			text := strings.TrimSpace(message.Content)
			if text == "" {
				return "", fmt.Errorf("OpenAI-compatible API returned no text")
			}
			return text, nil
		}

		messages = append(messages, message)
		for _, call := range message.ToolCalls {
			args := map[string]any{}
			if strings.TrimSpace(call.Function.Arguments) != "" {
				if err := json.Unmarshal([]byte(call.Function.Arguments), &args); err != nil {
					messages = append(messages, chatMessage{Role: "tool", ToolCallID: call.ID, Content: fmt.Sprintf("Tool %s failed: invalid arguments: %v", call.Function.Name, err)})
					continue
				}
			}
			text, err := client.CallTool(ctx, call.Function.Name, args)
			if err != nil {
				text = "Tool " + call.Function.Name + " failed: " + err.Error()
			}
			messages = append(messages, chatMessage{Role: "tool", ToolCallID: call.ID, Content: text})
		}
	}
	return "", fmt.Errorf("exceeded tool loop limit of %d turns", maxTurns)
}

func errorsNoChoices() error { return fmt.Errorf("OpenAI-compatible API returned no choices") }

func QuavenceProvider(apiKey, model string) (Provider, error) {
	provider := Provider{
		APIKey:  strings.TrimSpace(apiKey),
		Model:   strings.TrimSpace(model),
		BaseURL: "https://quavence.com/v1",
	}
	if strings.TrimSpace(provider.Model) == "" {
		provider.Model = DefaultModel
	}
	if err := provider.Validate(); err != nil {
		return Provider{}, fmt.Errorf("quavence credentials: %w", err)
	}
	return provider, nil
}

func OpenAIProvider(apiKey, model, baseURL string) (Provider, error) {
	provider := Provider{
		APIKey:  strings.TrimSpace(apiKey),
		Model:   strings.TrimSpace(model),
		BaseURL: strings.TrimRight(strings.TrimSpace(baseURL), "/"),
	}
	if strings.TrimSpace(provider.Model) == "" {
		provider.Model = DefaultModel
	}
	if strings.TrimSpace(provider.BaseURL) == "" {
		provider.BaseURL = DefaultBaseURL
	}
	if err := provider.Validate(); err != nil {
		return Provider{}, fmt.Errorf("openai credentials: %w", err)
	}
	return provider, nil
}
