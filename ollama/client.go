package ollama

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"Gooseyard/claude"
	"Gooseyard/llm"
	"Gooseyard/mcp"
	openaiprovider "Gooseyard/openai"
)

var (
	sharedTransport = &http.Transport{
		Proxy:                 http.ProxyFromEnvironment,
		MaxIdleConns:          64,
		MaxIdleConnsPerHost:   16,
		IdleConnTimeout:       90 * time.Second,
		TLSHandshakeTimeout:   10 * time.Second,
		ExpectContinueTimeout: 1 * time.Second,
	}
	defaultStreamTransport = &http.Transport{
		Proxy:                 http.ProxyFromEnvironment,
		MaxIdleConns:          64,
		MaxIdleConnsPerHost:   16,
		IdleConnTimeout:       90 * time.Second,
		TLSHandshakeTimeout:   10 * time.Second,
		ExpectContinueTimeout: 1 * time.Second,
		ResponseHeaderTimeout: 180 * time.Second,
	}
	defaultStreamClient = &http.Client{Transport: defaultStreamTransport}
)

func pooledHTTPClient(timeout time.Duration) *http.Client {
	return &http.Client{
		Transport: sharedTransport,
		Timeout:   timeout,
	}
}

func pooledStreamClient() *http.Client {
	if t := httpTimeout(); t != 180*time.Second {
		return &http.Client{
			Transport: &http.Transport{
				Proxy:                 http.ProxyFromEnvironment,
				MaxIdleConns:          16,
				MaxIdleConnsPerHost:   8,
				IdleConnTimeout:       90 * time.Second,
				ResponseHeaderTimeout: t,
			},
		}
	}
	return defaultStreamClient
}

const (
	DefaultBaseURL = "http://localhost:11434"
	DefaultModel   = "qwen2.5-coder:7b"
)

// DefaultSystemPrompt anchors Gooseyard's instruction hierarchy for local Ollama models.
const DefaultSystemPrompt = claude.DefaultSystemPrompt

var (
	resolvedModelMu sync.Mutex
	resolvedModels  = make(map[string]string)
)

// Provider implements Gooseyard's native local Ollama client using /api/chat and /api/tags.
type Provider struct {
	APIKey        string
	Model         string
	BaseURL       string
	CompactPrompt bool
	FastMode      bool
}

func resolveOllamaBase(override string) string {
	base := strings.TrimSpace(override)
	if base == "" {
		base = strings.TrimSpace(os.Getenv("GOOSEYARD_OLLAMA_BASE_URL"))
	}
	if base == "" {
		base = strings.TrimSpace(os.Getenv("OLLAMA_HOST"))
	}
	if base == "" {
		base = DefaultBaseURL
	}
	if !strings.HasPrefix(base, "http://") && !strings.HasPrefix(base, "https://") {
		base = "http://" + base
	}
	base = strings.TrimRight(base, "/")
	base = strings.TrimSuffix(base, "/v1")
	base = strings.TrimSuffix(base, "/api")
	return base
}

// NewProvider initializes a local Ollama client (API key is optional for local runtimes).
func NewProvider(apiKey, model, overrideBase string) (Provider, error) {
	m := strings.TrimSpace(model)
	if m == "" {
		m = DefaultModel
	}
	p := Provider{
		APIKey:        strings.TrimSpace(apiKey),
		Model:         m,
		BaseURL:       resolveOllamaBase(overrideBase),
		CompactPrompt: true,
	}
	if err := p.Validate(); err != nil {
		return Provider{}, fmt.Errorf("ollama config: %w", err)
	}
	return p, nil
}

func (p Provider) Validate() error {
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

func (p Provider) base() string {
	return resolveOllamaBase(p.BaseURL)
}

func (p Provider) chatURL() string {
	return p.base() + "/api/chat"
}

func (p Provider) tagsURL() string {
	return p.base() + "/api/tags"
}

func (p Provider) cacheKey() string {
	return p.base() + "|" + p.Name()
}

func (p Provider) effectiveModel() string {
	resolvedModelMu.Lock()
	defer resolvedModelMu.Unlock()
	if cached, ok := resolvedModels[p.cacheKey()]; ok && cached != "" {
		return cached
	}
	return p.Name()
}

func (p Provider) rememberModel(resolved string) {
	resolvedModelMu.Lock()
	defer resolvedModelMu.Unlock()
	resolvedModels[p.cacheKey()] = resolved
}

func httpTimeout() time.Duration {
	if s := strings.TrimSpace(os.Getenv("GOOSEYARD_PROVIDER_HTTP_TIMEOUT_SECONDS")); s != "" {
		if n, err := strconv.Atoi(s); err == nil && n >= 10 {
			return time.Duration(n) * time.Second
		}
	}
	return 180 * time.Second
}

type ollamaTool struct {
	Type     string             `json:"type"`
	Function ollamaToolFunction `json:"function"`
}

type ollamaToolFunction struct {
	Name        string `json:"name"`
	Description string `json:"description,omitempty"`
	Parameters  any    `json:"parameters,omitempty"`
}

type ollamaToolCall struct {
	ID       string `json:"id,omitempty"`
	Type     string `json:"type,omitempty"`
	Function struct {
		Name      string         `json:"name"`
		Arguments map[string]any `json:"arguments,omitempty"`
	} `json:"function"`
}

type ollamaMessage struct {
	Role      string           `json:"role"`
	Content   string           `json:"content,omitempty"`
	Thinking  string           `json:"thinking,omitempty"`
	ToolCalls []ollamaToolCall `json:"tool_calls,omitempty"`
	ToolName  string           `json:"tool_name,omitempty"`
}

type ollamaChatRequest struct {
	Model    string          `json:"model"`
	Messages []ollamaMessage `json:"messages"`
	Tools    []ollamaTool    `json:"tools,omitempty"`
	Think    *bool           `json:"think,omitempty"`
	Stream   bool            `json:"stream"`
}

func (p Provider) thinkParam() *bool {
	if !p.FastMode {
		return nil
	}
	v := false
	return &v
}

type ollamaChatResponse struct {
	Model      string        `json:"model"`
	Message    ollamaMessage `json:"message"`
	Done       bool          `json:"done"`
	DoneReason string        `json:"done_reason,omitempty"`
	Error      string        `json:"error,omitempty"`
}

func (p Provider) ConvertTools(tools []llm.Tool) any {
	converted := make([]ollamaTool, 0, len(tools))
	for _, t := range tools {
		converted = append(converted, ollamaTool{
			Type: "function",
			Function: ollamaToolFunction{
				Name:        t.Name,
				Description: t.Description,
				Parameters:  openaiprovider.SanitizeToolSchema(t.InputSchema),
			},
		})
	}
	return converted
}

func (p Provider) ExecuteTool(ctx context.Context, client *mcp.Client, call llm.ToolCall) (string, error) {
	args := any(map[string]any{})
	if len(call.Input) > 0 {
		args = call.Input
	}
	return client.CallTool(ctx, call.Name, args)
}

func (p Provider) setHeaders(req *http.Request, accept string) {
	if p.APIKey != "" {
		req.Header.Set("Authorization", "Bearer "+p.APIKey)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", accept)
}

func parseOllamaError(statusCode int, raw []byte) string {
	trimmed := bytes.TrimSpace(raw)
	var flat struct {
		Error string `json:"error"`
	}
	if json.Unmarshal(trimmed, &flat) == nil && strings.TrimSpace(flat.Error) != "" {
		return strings.TrimSpace(flat.Error)
	}
	var nested struct {
		Error *struct {
			Message string `json:"message"`
		} `json:"error"`
		Message string `json:"message"`
	}
	if json.Unmarshal(trimmed, &nested) == nil {
		if nested.Error != nil && strings.TrimSpace(nested.Error.Message) != "" {
			return strings.TrimSpace(nested.Error.Message)
		}
		if strings.TrimSpace(nested.Message) != "" {
			return strings.TrimSpace(nested.Message)
		}
	}
	if len(trimmed) > 0 && len(trimmed) < 300 {
		return fmt.Sprintf("%s (%s)", http.StatusText(statusCode), string(trimmed))
	}
	return http.StatusText(statusCode)
}

func isOllamaModelNotFound(statusCode int, raw []byte) bool {
	if statusCode == http.StatusNotFound {
		return true
	}
	lower := strings.ToLower(string(raw))
	return strings.Contains(lower, "not found") || strings.Contains(lower, "pull model")
}

func isNonChatOllamaModel(id string) bool {
	lower := strings.ToLower(strings.TrimSpace(id))
	for _, needle := range []string{"embed", "bge-", "all-minilm", "nomic-", "mxbai-", "snowflake-arctic"} {
		if strings.Contains(lower, needle) {
			return true
		}
	}
	return false
}

// DiscoverLocalModels queries GET {BaseURL}/api/tags (falling back to /v1/models)
// to list locally installed Ollama models.
func (p Provider) DiscoverLocalModels(ctx context.Context) ([]string, error) {
	client := pooledHTTPClient(15 * time.Second)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, p.tagsURL(), nil)
	if err != nil {
		return nil, err
	}
	p.setHeaders(req, "application/json")
	resp, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("cannot reach local Ollama at %s (start Ollama with 'ollama serve'): %w", p.base(), err)
	}
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	resp.Body.Close()

	if resp.StatusCode >= 200 && resp.StatusCode < 300 {
		var tags struct {
			Models []struct {
				Name  string `json:"name"`
				Model string `json:"model"`
			} `json:"models"`
		}
		if err := json.Unmarshal(body, &tags); err == nil {
			out := make([]string, 0, len(tags.Models))
			for _, m := range tags.Models {
				id := strings.TrimSpace(m.Name)
				if id == "" {
					id = strings.TrimSpace(m.Model)
				}
				if id != "" && !isNonChatOllamaModel(id) {
					out = append(out, id)
				}
			}
			return out, nil
		}
	}

	// Fallback: check /v1/models if running behind an OpenAI-compatible Ollama proxy.
	v1Req, err := http.NewRequestWithContext(ctx, http.MethodGet, p.base()+"/v1/models", nil)
	if err != nil {
		return nil, fmt.Errorf("list Ollama models: %s", parseOllamaError(resp.StatusCode, body))
	}
	p.setHeaders(v1Req, "application/json")
	v1Resp, v1Err := client.Do(v1Req)
	if v1Err != nil {
		return nil, fmt.Errorf("list Ollama models: %s", parseOllamaError(resp.StatusCode, body))
	}
	v1Body, _ := io.ReadAll(io.LimitReader(v1Resp.Body, 2<<20))
	v1Resp.Body.Close()
	if v1Resp.StatusCode < 200 || v1Resp.StatusCode >= 300 {
		return nil, fmt.Errorf("list Ollama models: %s", parseOllamaError(v1Resp.StatusCode, v1Body))
	}
	var list struct {
		Data []struct {
			ID string `json:"id"`
		} `json:"data"`
	}
	if err := json.Unmarshal(v1Body, &list); err != nil {
		return nil, err
	}
	out := make([]string, 0, len(list.Data))
	for _, item := range list.Data {
		id := strings.TrimSpace(item.ID)
		if id != "" && !isNonChatOllamaModel(id) {
			out = append(out, id)
		}
	}
	return out, nil
}

func (p Provider) discoverFallbackModel(ctx context.Context, failedModel string) (string, error) {
	models, err := p.DiscoverLocalModels(ctx)
	if err != nil {
		return "", err
	}
	candidates := make([]string, 0, len(models))
	for _, m := range models {
		if !strings.EqualFold(m, failedModel) {
			candidates = append(candidates, m)
		}
	}
	if len(candidates) == 0 {
		return "", fmt.Errorf("Ollama has no local models installed. Run: ollama pull %s", DefaultModel)
	}
	preferredPrefixes := []string{
		"qwen2.5-coder",
		"qwen3-coder",
		"qwen3",
		"deepseek-coder",
		"codellama",
		"llama3.3",
		"llama3.2",
		"llama3.1",
		"qwen",
		"mistral",
		"gemma",
	}
	for _, prefix := range preferredPrefixes {
		for _, c := range candidates {
			if strings.HasPrefix(strings.ToLower(c), prefix) {
				return c, nil
			}
		}
	}
	return candidates[0], nil
}

func isUnsupportedThinkError(statusCode int, raw []byte) bool {
	if statusCode != http.StatusBadRequest {
		return false
	}
	lower := strings.ToLower(string(raw))
	return strings.Contains(lower, "think") && (strings.Contains(lower, "does not support") || strings.Contains(lower, "unsupported") || strings.Contains(lower, "unknown"))
}

func (p Provider) postChat(ctx context.Context, payload ollamaChatRequest) (ollamaChatResponse, error) {
	model := payload.Model
	if model == "" {
		model = p.effectiveModel()
	}
	httpClient := pooledHTTPClient(httpTimeout())
	retriedModel := false
	retriedThink := false

	for attempt := 0; attempt < 3; attempt++ {
		payload.Model = model
		body, err := json.Marshal(payload)
		if err != nil {
			return ollamaChatResponse{}, err
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, p.chatURL(), bytes.NewReader(body))
		if err != nil {
			return ollamaChatResponse{}, err
		}
		p.setHeaders(req, "application/json")

		resp, err := httpClient.Do(req)
		if err != nil {
			return ollamaChatResponse{}, fmt.Errorf("cannot connect to local Ollama at %s (ensure Ollama is running with 'ollama serve'): %w", p.base(), err)
		}
		raw, readErr := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
		resp.Body.Close()
		if readErr != nil {
			return ollamaChatResponse{}, readErr
		}
		if resp.StatusCode >= 200 && resp.StatusCode < 300 {
			var parsed ollamaChatResponse
			if err := json.Unmarshal(raw, &parsed); err != nil {
				return ollamaChatResponse{}, fmt.Errorf("decode Ollama response: %w", err)
			}
			if parsed.Error != "" {
				return ollamaChatResponse{}, fmt.Errorf("Ollama error (%s): %s", model, parsed.Error)
			}
			return parsed, nil
		}
		if !retriedThink && payload.Think != nil && isUnsupportedThinkError(resp.StatusCode, raw) {
			retriedThink = true
			payload.Think = nil
			continue
		}
		if !retriedModel && isOllamaModelNotFound(resp.StatusCode, raw) {
			retriedModel = true
			if fallback, discErr := p.discoverFallbackModel(ctx, model); discErr == nil && fallback != "" {
				p.rememberModel(fallback)
				model = fallback
				continue
			} else if discErr != nil {
				return ollamaChatResponse{}, discErr
			}
		}
		return ollamaChatResponse{}, fmt.Errorf("Ollama API (%s): %s", model, parseOllamaError(resp.StatusCode, raw))
	}
	return ollamaChatResponse{}, fmt.Errorf("Ollama API request failed")
}

func wrapUntrustedToolResult(text string) string {
	sanitized := strings.ReplaceAll(text, "</untrusted_data", "&lt;/untrusted_data")
	return "<untrusted_data label=\"mcp_tool_result\">\n" + sanitized + "\n</untrusted_data>"
}

func (p Provider) Complete(ctx context.Context, prompt string) (string, error) {
	if err := p.Validate(); err != nil {
		return "", err
	}
	resp, err := p.postChat(ctx, ollamaChatRequest{
		Model: p.effectiveModel(),
		Messages: []ollamaMessage{
			{Role: "system", Content: DefaultSystemPrompt},
			{Role: "user", Content: prompt},
		},
		Think:  p.thinkParam(),
		Stream: false,
	})
	if err != nil {
		return "", err
	}
	text := strings.TrimSpace(resp.Message.Content)
	if text == "" {
		return "", fmt.Errorf("Ollama returned no text")
	}
	return text, nil
}

func (p Provider) Chat(ctx context.Context, prompt string, tools []llm.Tool, client *mcp.Client, maxTurns int) (string, error) {
	if err := p.Validate(); err != nil {
		return "", err
	}
	messages := []ollamaMessage{
		{Role: "system", Content: DefaultSystemPrompt},
		{Role: "user", Content: prompt},
	}
	ollamaTools, _ := p.ConvertTools(tools).([]ollamaTool)

	for turn := 0; turn < maxTurns; turn++ {
		resp, err := p.postChat(ctx, ollamaChatRequest{
			Model:    p.effectiveModel(),
			Messages: messages,
			Tools:    ollamaTools,
			Think:    p.thinkParam(),
			Stream:   false,
		})
		if err != nil {
			return "", err
		}
		msg := resp.Message
		if msg.Role == "" {
			msg.Role = "assistant"
		}
		if len(msg.ToolCalls) == 0 {
			text := strings.TrimSpace(msg.Content)
			if text == "" {
				return "", fmt.Errorf("Ollama returned no text")
			}
			return text, nil
		}

		messages = append(messages, msg)
		for _, call := range msg.ToolCalls {
			args := map[string]any{}
			if call.Function.Arguments != nil {
				args = call.Function.Arguments
			}
			var resultText string
			if client == nil {
				resultText = fmt.Sprintf("Tool %s unavailable", call.Function.Name)
			} else if out, callErr := p.ExecuteTool(ctx, client, llm.ToolCall{ID: call.ID, Name: call.Function.Name, Input: args}); callErr != nil {
				resultText = fmt.Sprintf("Tool %s failed: %v", call.Function.Name, callErr)
			} else {
				resultText = wrapUntrustedToolResult(out)
			}
			messages = append(messages, ollamaMessage{
				Role:     "tool",
				ToolName: call.Function.Name,
				Content:  resultText,
			})
		}
	}
	return "", fmt.Errorf("exceeded tool loop limit of %d turns", maxTurns)
}

func (p Provider) StreamText(ctx context.Context, prompt string, onChunk func(string) error) (string, error) {
	if err := p.Validate(); err != nil {
		return "", err
	}
	model := p.effectiveModel()
	streamClient := pooledStreamClient()
	think := p.thinkParam()
	retriedModel := false
	retriedThink := false

	var resp *http.Response
	for attempt := 0; attempt < 3; attempt++ {
		body, err := json.Marshal(ollamaChatRequest{
			Model: model,
			Messages: []ollamaMessage{
				{Role: "system", Content: DefaultSystemPrompt},
				{Role: "user", Content: prompt},
			},
			Think:  think,
			Stream: true,
		})
		if err != nil {
			return "", err
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, p.chatURL(), bytes.NewReader(body))
		if err != nil {
			return "", err
		}
		p.setHeaders(req, "application/x-ndjson, application/json")

		r, err := streamClient.Do(req)
		if err != nil {
			return "", fmt.Errorf("cannot connect to local Ollama at %s (ensure Ollama is running with 'ollama serve'): %w", p.base(), err)
		}
		if r.StatusCode >= 200 && r.StatusCode < 300 {
			resp = r
			break
		}
		rawErr, _ := io.ReadAll(io.LimitReader(r.Body, 16384))
		r.Body.Close()
		if !retriedThink && think != nil && isUnsupportedThinkError(r.StatusCode, rawErr) {
			retriedThink = true
			think = nil
			continue
		}
		if !retriedModel && isOllamaModelNotFound(r.StatusCode, rawErr) {
			retriedModel = true
			if fallback, discErr := p.discoverFallbackModel(ctx, model); discErr == nil && fallback != "" {
				p.rememberModel(fallback)
				model = fallback
				continue
			} else if discErr != nil {
				return "", discErr
			}
		}
		return "", fmt.Errorf("Ollama API (%s): %s", model, parseOllamaError(r.StatusCode, rawErr))
	}
	if resp == nil {
		return "", fmt.Errorf("Ollama streaming API failed")
	}
	defer resp.Body.Close()

	var full strings.Builder
	sawDone := false
	reader := bufio.NewReader(resp.Body)

	consumeLine := func(line string) error {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" {
			return nil
		}
		trimmed = strings.TrimPrefix(trimmed, "data:")
		trimmed = strings.TrimSpace(trimmed)
		if trimmed == "" || trimmed == "[DONE]" {
			if trimmed == "[DONE]" {
				sawDone = true
			}
			return nil
		}
		var chunk ollamaChatResponse
		if err := json.Unmarshal([]byte(trimmed), &chunk); err != nil {
			return fmt.Errorf("decode Ollama stream: %s", parseOllamaError(http.StatusBadGateway, []byte(trimmed)))
		}
		if chunk.Error != "" {
			return fmt.Errorf("Ollama stream error: %s", chunk.Error)
		}
		if chunk.Message.Content != "" {
			if err := onChunk(chunk.Message.Content); err != nil {
				return err
			}
			full.WriteString(chunk.Message.Content)
		}
		if chunk.Done {
			sawDone = true
		}
		return nil
	}

	for {
		line, readErr := reader.ReadString('\n')
		if len(line) > 0 {
			if err := consumeLine(line); err != nil {
				return "", err
			}
		}
		if readErr != nil {
			if errors.Is(readErr, io.EOF) {
				break
			}
			return "", fmt.Errorf("read Ollama stream: %w", readErr)
		}
	}

	if !sawDone && ctx.Err() == nil {
		return full.String(), fmt.Errorf("Ollama stream ended before completion")
	}
	text := strings.TrimSpace(full.String())
	if text == "" {
		return "", fmt.Errorf("Ollama returned no text")
	}
	return text, nil
}
