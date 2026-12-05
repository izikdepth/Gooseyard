package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"

	"Gooseyard/api"
	"Gooseyard/claude"
	gooseyardgno "Gooseyard/gno"
	"Gooseyard/llm"
	"Gooseyard/mcp"

	"github.com/anthropics/anthropic-sdk-go/v2"
)

const maxToolTurns = 10

func main() {
	if err := run(context.Background(), os.Args[1:]); err != nil {
		fmt.Fprintf(os.Stderr, "error: %v\n", err)
		os.Exit(1)
	}
}

func run(ctx context.Context, args []string) error {
	serve := shouldServe(args)
	health := gooseyardgno.HealthCheck(ctx)
	if health.Status != "passed" {
		if !serve || strings.TrimSpace(os.Getenv("GOOSEYARD_REQUIRE_SANDBOX")) == "1" {
			return fmt.Errorf("Gno sandbox startup health check failed: %s", health.Error)
		}
		fmt.Fprintf(os.Stderr, "gooseyard: Gno sandbox check unavailable (%s); starting HTTP API with /api/gno/build and /api/gno/test returning unavailable\n", health.Error)
	}
	if serve {
		return serveHTTP(ctx, args)
	}

	prompt, err := buildPrompt(args)
	if err != nil {
		return err
	}

	providerCfg, err := parseProviderConfig(args)
	if err != nil {
		return err
	}

	provider, err := initProvider(providerCfg)
	if err != nil {
		return err
	}

	binaryPath, err := mcp.ResolveGnomcpBinary()
	if err != nil {
		return err
	}

	client, err := mcp.Connect(ctx, binaryPath)
	if err != nil {
		return err
	}
	defer func() { _ = client.Close() }()

	toolList, err := client.Tools(ctx)
	if err != nil {
		return err
	}
	if len(toolList) == 0 {
		return errors.New("gnomcp returned zero tools")
	}

	modelTools := make([]llm.Tool, 0, len(toolList))
	for _, tool := range toolList {
		modelTools = append(modelTools, llm.Tool{
			Name:        tool.Name,
			Description: tool.Description,
			InputSchema: tool.InputSchema,
		})
	}

	type chatProvider interface {
		Chat(context.Context, string, []llm.Tool, *mcp.Client, int) (string, error)
	}

	switch typedProvider := provider.(type) {
	case claude.Provider:
		anthropicClient := typedProvider.Client()
		messages := []anthropic.MessageParam{anthropic.NewUserMessage(anthropic.NewTextBlock(prompt))}

		for turn := 0; turn < maxToolTurns; turn++ {
			resp, err := anthropicClient.Messages.New(ctx, anthropic.MessageNewParams{
				Model:     typedProvider.Name(),
				MaxTokens: 4096,
				Messages:  messages,
				Tools:     typedProvider.ConvertTools(modelTools).([]anthropic.ToolUnionParam),
			})
			if err != nil {
				return fmt.Errorf("call anthropic messages API: %w", err)
			}

			assistantBlocks := make([]anthropic.ContentBlockParamUnion, 0, len(resp.Content))
			toolResultBlocks := make([]anthropic.ContentBlockParamUnion, 0)
			madeToolCall := false

			for _, block := range resp.Content {
				assistantBlocks = append(assistantBlocks, block.ToParam())
				switch block.Type {
				case "tool_use":
					madeToolCall = true
					call := llm.ToolCall{ID: block.ID, Name: block.Name, Input: map[string]any{}}
					if len(block.Input) > 0 && string(block.Input) != "null" {
						if err := json.Unmarshal(block.Input, &call.Input); err != nil {
							toolResultBlocks = append(toolResultBlocks, anthropic.NewToolResultBlock(block.ID, fmt.Sprintf("Tool %s failed: %v", block.Name, err), true))
							continue
						}
					}
					resultText, err := typedProvider.ExecuteTool(ctx, client, call)
					if err != nil {
						toolResultBlocks = append(toolResultBlocks, anthropic.NewToolResultBlock(block.ID, fmt.Sprintf("Tool %s failed: %v", block.Name, err), true))
						continue
					}
					toolResultBlocks = append(toolResultBlocks, anthropic.NewToolResultBlock(block.ID, resultText, false))
				}
			}

			if !madeToolCall {
				claude.PrintTextBlocks(resp.Content)
				return nil
			}

			messages = append(messages,
				anthropic.NewAssistantMessage(assistantBlocks...),
				anthropic.NewUserMessage(toolResultBlocks...),
			)
		}
		return fmt.Errorf("exceeded tool loop limit of %d turns", maxToolTurns)
	case chatProvider:
		text, err := typedProvider.Chat(ctx, prompt, modelTools, client, maxToolTurns)
		if err != nil {
			return err
		}
		fmt.Println(text)
		return nil
	default:
		return fmt.Errorf("unsupported provider implementation: %T", provider)
	}
}

func initProvider(cfg llm.ProviderConfig) (llm.Provider, error) {
	return api.ResolveProvider(cfg)
}

func shouldServe(args []string) bool {
	for _, arg := range args {
		switch strings.TrimSpace(arg) {
		case "--serve", "--server", "--api", "--http":
			return true
		}
	}
	return false
}

func normalizeListenAddr(raw string) string {
	addr := strings.TrimSpace(raw)
	if addr == "" {
		return ":8080"
	}
	for _, r := range addr {
		if r < '0' || r > '9' {
			return addr
		}
	}
	return ":" + addr
}

func serveHTTP(ctx context.Context, args []string) error {
	addr := os.Getenv("PORT")
	if addr == "" {
		addr = ":8080"
	}

	for i := 0; i < len(args); i++ {
		switch args[i] {
		case "--port", "--addr":
			if i+1 < len(args) {
				addr = args[i+1]
				i++
			}
		case "--port=", "--addr=":
			// no-op: handled by flag parsing above
		}
	}

	for i := 0; i < len(args); i++ {
		switch {
		case strings.HasPrefix(args[i], "--port="):
			addr = strings.TrimPrefix(args[i], "--port=")
		case strings.HasPrefix(args[i], "--addr="):
			addr = strings.TrimPrefix(args[i], "--addr=")
		}
	}

	addr = normalizeListenAddr(addr)
	fmt.Fprintf(os.Stderr, "starting HTTP API on %s\n", addr)
	return api.Run(ctx, addr, nil)
}

func parseProviderConfig(args []string) (llm.ProviderConfig, error) {
	cfg := llm.ProviderConfig{}
	for i := 0; i < len(args); i++ {
		arg := strings.TrimSpace(args[i])
		switch {
		case arg == "--provider" || arg == "--api-key" || arg == "--model":
			if i+1 >= len(args) {
				continue
			}
			value := strings.TrimSpace(args[i+1])
			switch arg {
			case "--provider":
				cfg.Name = value
			case "--api-key":
				cfg.APIKey = value
			case "--model":
				cfg.Model = value
			}
			i++
		case strings.HasPrefix(arg, "--provider="):
			cfg.Name = strings.TrimPrefix(arg, "--provider=")
		case strings.HasPrefix(arg, "--api-key="):
			cfg.APIKey = strings.TrimPrefix(arg, "--api-key=")
		case strings.HasPrefix(arg, "--model="):
			cfg.Model = strings.TrimPrefix(arg, "--model=")
		case arg == "--help" || arg == "-h":
			return cfg, fmt.Errorf("usage: %s [--provider claude] [--api-key <key>] [--model <model>] [prompt]", os.Args[0])
		default:
			if cfg.Name == "" {
				cfg.Name = arg
			}
		}
	}
	if cfg.Name == "" {
		cfg.Name = os.Getenv("MODEL_PROVIDER")
	}
	if cfg.APIKey == "" && !llm.AllowsEmptyAPIKey(cfg.Name) {
		// API keys must be supplied by the caller; system environment credentials are intentionally ignored.
		return cfg, fmt.Errorf("%s API key is required", cfg.Name)
	}
	if cfg.Model == "" {
		cfg.Model = os.Getenv("MODEL_NAME")
	}
	if err := cfg.Validate(); err != nil {
		return cfg, err
	}
	return cfg, nil
}

func buildPrompt(args []string) (string, error) {
	if len(args) > 0 {
		var filtered []string
		for _, arg := range args {
			switch arg {
			case "--provider", "--api-key", "--model", "--help", "-h":
				continue
			default:
				if strings.HasPrefix(arg, "--provider=") || strings.HasPrefix(arg, "--api-key=") || strings.HasPrefix(arg, "--model=") {
					continue
				}
				filtered = append(filtered, arg)
			}
		}
		if len(filtered) > 0 {
			return api.BuildGooseyardWorkflowPrompt(strings.Join(filtered, " ")), nil
		}
	}

	data, err := os.ReadFile("/dev/stdin")
	if err != nil {
		return "", fmt.Errorf("read prompt from stdin: %w", err)
	}
	return api.BuildGooseyardWorkflowPrompt(strings.TrimSpace(string(data))), nil
}
