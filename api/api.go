package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"Nubia/claude"
	"Nubia/gno"
	"Nubia/llm"
	"Nubia/mcp"
	openaiprovider "Nubia/openai"

	"github.com/anthropics/anthropic-sdk-go/v2"
)

const DefaultMaxToolTurns = 10
const DefaultGnoNetwork = "onyx"
const maxRequestBodySize int64 = 1 << 20

var supportedGnoNetworks = map[string]struct{}{
	"onyx":        {},
	"onyx-1":      {},
	"testnet":     {},
	"gno-testnet": {},
	"gnoland-1":   {},
	"gno-mainnet": {},
	"mainnet":     {},
}

// ContractDeployRequest is the JSON payload used to queue a contract deployment request.
type ContractDeployRequest struct {
	Network     string `json:"network"`
	NoWait      bool   `json:"no_wait"`
	Name        string `json:"name"`
	PackagePath string `json:"package_path"`
	Source      string `json:"source"`
	Sender      string `json:"sender"`
	GasWanted   string `json:"gas_wanted"`
	GasFee      string `json:"gas_fee"`
	Memo        string `json:"memo"`
}

// ContractGenerationRequest defines a prompt-driven contract-generation job.
type ContractGenerationRequest struct {
	Network      string `json:"network"`
	Name         string `json:"name"`
	PackagePath  string `json:"package_path"`
	Prompt       string `json:"prompt"`
	Requirements string `json:"requirements"`
	Provider     string `json:"provider"`
	APIKey       string `json:"api_key"`
	Model        string `json:"model"`
}

// ContractDeployResponse is returned when a deployment job has been accepted.
type ContractDeployResponse struct {
	JobID       string    `json:"job_id"`
	Status      string    `json:"status"`
	Network     string    `json:"network"`
	PackagePath string    `json:"package_path,omitempty"`
	Message     string    `json:"message,omitempty"`
	SubmittedAt time.Time `json:"submitted_at"`
}

// ContractGenerationResponse contains generated contract source and test notes.
type ContractGenerationResponse struct {
	Status      string `json:"status"`
	Network     string `json:"network"`
	Name        string `json:"name,omitempty"`
	PackagePath string `json:"package_path,omitempty"`
	Prompt      string `json:"prompt,omitempty"`
	Source      string `json:"source,omitempty"`
	Tests       string `json:"tests,omitempty"`
	Message     string `json:"message,omitempty"`
}

// Request is the JSON payload the website sends to the model API.
// Request contains the per-request provider credentials supplied by the browser.
// The key is never persisted by the backend; it is only used for the current request.
type Request struct {
	Provider string `json:"provider"`
	APIKey   string `json:"api_key"`
	Model    string `json:"model"`
	Prompt   string `json:"prompt"`
	Message  string `json:"message"`
	Text     string `json:"text"`
}

func (r Request) normalizePrompt() string {
	if strings.TrimSpace(r.Prompt) != "" {
		return strings.TrimSpace(r.Prompt)
	}
	if strings.TrimSpace(r.Message) != "" {
		return strings.TrimSpace(r.Message)
	}
	if strings.TrimSpace(r.Text) != "" {
		return strings.TrimSpace(r.Text)
	}
	return ""
}

func shouldUseContractAuthoringPrompt(raw string) bool {
	q := strings.ToLower(strings.TrimSpace(raw))
	if q == "" {
		return false
	}
	keywords := []string{"contract", "smart contract", "realm", "gno", "gnoland", "deploy", "package", "vm/qfile"}
	for _, keyword := range keywords {
		if strings.Contains(q, keyword) {
			return true
		}
	}
	return false
}

type workflowConfig struct {
	Modules []string
}

func defaultWorkflowConfig() workflowConfig {
	return workflowConfig{
		Modules: []string{
			"00-primary-cosmic-bull-discovery.md",
			"01-project-assistant.md",
			"02-start-and-environment-setup.md",
			"03-gno-development.md",
			"04-test-and-verify.md",
			"05-security-review.md",
			"06-gno-mcp-integration.md",
		},
	}
}

func BuildNubiaWorkflowPrompt(raw string) string {
	return buildNubiaWorkflowPrompt(raw)
}

func buildNubiaWorkflowPrompt(raw string) string {
	workflowText := strings.TrimSpace(loadPromptWorkflow(defaultWorkflowConfig()))
	userText := strings.TrimSpace(raw)
	if workflowText == "" {
		workflowText = "Default workflow: Discover before rebuilding. Reuse before duplicating. Verify before claiming success."
	}
	if userText == "" {
		return workflowText
	}
	return strings.TrimSpace(fmt.Sprintf("%s\n\nUser request:\n%s", workflowText, userText))
}

func loadPromptWorkflow(cfg workflowConfig) string {
	if len(cfg.Modules) == 0 {
		cfg = defaultWorkflowConfig()
	}

	promptDir := resolvePromptDir()
	if promptDir == "" {
		return ""
	}

	parts := make([]string, 0, len(cfg.Modules))
	for _, fileName := range cfg.Modules {
		path := filepath.Join(promptDir, fileName)
		content, err := os.ReadFile(path)
		if err != nil {
			continue
		}
		text := strings.TrimSpace(string(content))
		if text == "" {
			continue
		}
		parts = append(parts, text)
	}
	return strings.Join(parts, "\n\n")
}

func resolvePromptDir() string {
	cwd, err := os.Getwd()
	if err == nil {
		for dir := cwd; ; dir = filepath.Dir(dir) {
			candidate := filepath.Join(dir, "prompts")
			info, statErr := os.Stat(candidate)
			if statErr == nil && info.IsDir() {
				return candidate
			}
			parent := filepath.Dir(dir)
			if parent == dir {
				break
			}
		}
	}

	exePath, err := os.Executable()
	if err == nil {
		candidate := filepath.Join(filepath.Dir(exePath), "prompts")
		if info, statErr := os.Stat(candidate); statErr == nil && info.IsDir() {
			return candidate
		}
	}
	return ""
}

func buildContractAuthoringPrompt(raw string) string {
	prompt := strings.TrimSpace(raw)
	workflow := buildNubiaWorkflowPrompt(prompt)
	return strings.TrimSpace(fmt.Sprintf(`You are an expert Gno smart contract author targeting the Gno Onyx testnet.

Before writing any new package or contract code, use the available Gno tools to inspect the chain and source, and check existing Cosmic Bull assets and packages first. If a package or helper from Cosmic Bull can satisfy the requirement, reuse it instead of creating a new one from scratch.

Hard rules:
- check existing Cosmic Bull assets and package references before inventing a new implementation
- reuse a package before creating a new one whenever a Cosmic Bull asset already covers the need
- prefer reusing a valid package path from Cosmic Bull when possible
- write valid Gno source code for the Onyx testnet
- write matching test code for the contract behavior
- include matching Gno test code for the contract behavior
- if you must create a new package, keep the design minimal and production-safe
- explain any assumptions and cite the package path or asset you reused

%s

User request:
%s`, workflow, prompt))
}

// Response is the JSON body returned to the website.
type Response struct {
	Message string `json:"message,omitempty"`
	Error   string `json:"error,omitempty"`
}

// Handler executes a model request and returns the final assistant message.
type Handler func(context.Context, Request) (Response, error)

// Server exposes the API over HTTP.
type Server struct {
	Addr           string
	Handler        Handler
	AllowedOrigins []string
	RPCHTTPClient  *http.Client
}

func DefaultHandler() Handler {
	return func(ctx context.Context, req Request) (Response, error) {
		return Execute(ctx, req)
	}
}

func New(handler Handler) *Server {
	if handler == nil {
		handler = DefaultHandler()
	}
	return &Server{
		Handler:        handler,
		AllowedOrigins: defaultAllowedOrigins(),
	}
}

func NewServer(handler Handler) *Server {
	return New(handler)
}

func Run(ctx context.Context, addr string, handler Handler) error {
	if handler == nil {
		handler = DefaultHandler()
	}
	server := &http.Server{
		Addr:              addr,
		Handler:           New(handler),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       60 * time.Second,
		MaxHeaderBytes:    1 << 20,
	}

	if ctx != nil {
		go func() {
			<-ctx.Done()
			shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			_ = server.Shutdown(shutdownCtx)
		}()
	}

	if err := server.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}

func defaultAllowedOrigins() []string {
	origins := strings.TrimSpace(os.Getenv("ALLOWED_ORIGINS"))
	if origins == "" {
		return []string{"http://localhost:3000", "http://localhost:4173", "http://localhost:5173"}
	}
	parts := strings.Split(origins, ",")
	allowed := make([]string, 0, len(parts))
	for _, part := range parts {
		origin := strings.TrimSpace(part)
		if origin != "" {
			allowed = append(allowed, origin)
		}
	}
	return allowed
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r == nil {
		http.Error(w, "request is required", http.StatusBadRequest)
		return
	}

	switch r.URL.Path {
	case "/", "/health", "/api/health":
		s.handleHealth(w, r)
		return
	case "/api/chat", "/chat":
		s.handleChat(w, r)
		return
	case "/api/contracts/deploy", "/contracts/deploy":
		s.handleDeploy(w, r)
		return
	case "/api/contracts/generate", "/contracts/generate":
		s.handleGenerateContract(w, r)
		return
	case "/api/gno/build", "/gno/build":
		s.handleGnoBuild(w, r)
		return
	case "/api/gno/test", "/gno/test":
		s.handleGnoTest(w, r)
		return
	case "/api/gno/preview", "/gno/preview":
		s.handleGnoPreview(w, r)
		return
	case "/chain/status":
		s.handleChainStatus(w, r)
		return
	case "/fees/estimate":
		s.handleFeeEstimate(w, r)
		return
	case "/deploy/prepare":
		s.handleDeployPrepare(w, r)
		return
	default:
		if strings.HasPrefix(r.URL.Path, "/chain/tx/") {
			s.handleChainTx(w, r)
			return
		}
		if strings.HasPrefix(r.URL.Path, "/chain/balance/") {
			s.handleChainBalance(w, r)
			return
		}
		http.NotFound(w, r)
	}
}

func (s *Server) HandleHealth() http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		s.handleHealth(w, r)
	}
}

func (s *Server) HandleChat() http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		s.handleChat(w, r)
	}
}

func setNoStoreHeaders(w http.ResponseWriter) {
	w.Header().Set("Cache-Control", "no-store, no-cache, must-revalidate, private, max-age=0")
	w.Header().Set("Pragma", "no-cache")
	w.Header().Set("Expires", "0")
}

func (s *Server) setCORSHeaders(w http.ResponseWriter, r *http.Request) bool {
	origin := strings.TrimSpace(r.Header.Get("Origin"))
	w.Header().Set("Vary", "Origin")
	if origin == "" {
		return true
	}
	if len(s.AllowedOrigins) == 0 {
		http.Error(w, "origin not allowed", http.StatusForbidden)
		return false
	}
	for _, allowed := range s.AllowedOrigins {
		if origin == allowed {
			w.Header().Set("Access-Control-Allow-Origin", origin)
			w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
			w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization")
			return true
		}
	}
	http.Error(w, "origin not allowed", http.StatusForbidden)
	return false
}

func decodeJSONBody(w http.ResponseWriter, r *http.Request, dst any) error {
	if r.Body == nil {
		return errors.New("request body is required")
	}
	limited := http.MaxBytesReader(w, r.Body, maxRequestBodySize)
	decoder := json.NewDecoder(limited)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(dst); err != nil {
		return err
	}
	if err := decoder.Decode(&struct{}{}); err != io.EOF {
		if err == nil {
			return fmt.Errorf("invalid JSON: unexpected trailing data")
		}
		return err
	}
	return nil
}

func normalizeNetwork(network string) string {
	value := strings.TrimSpace(strings.ToLower(network))
	if value == "" {
		return DefaultGnoNetwork
	}
	return value
}

func isSupportedNetwork(network string) bool {
	_, ok := supportedGnoNetworks[normalizeNetwork(network)]
	return ok
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodOptions {
		w.Header().Set("Allow", "GET, OPTIONS")
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if !s.setCORSHeaders(w, r) {
		return
	}
	if r.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	setNoStoreHeaders(w)
	_ = json.NewEncoder(w).Encode(map[string]string{"status": "ok"})
}

func (s *Server) handleDeploy(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store, no-cache, must-revalidate, private, max-age=0")
	w.Header().Set("Pragma", "no-cache")
	w.Header().Set("Expires", "0")

	if r.Method != http.MethodPost && r.Method != http.MethodOptions {
		w.Header().Set("Allow", "GET, POST, OPTIONS")
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if r.Method == http.MethodOptions {
		if !s.setCORSHeaders(w, r) {
			return
		}
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if !s.setCORSHeaders(w, r) {
		return
	}

	var req ContractDeployRequest
	if err := decodeJSONBody(w, r, &req); err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			http.Error(w, "request body too large", http.StatusRequestEntityTooLarge)
			return
		}
		http.Error(w, fmt.Sprintf("invalid JSON: %v", err), http.StatusBadRequest)
		return
	}

	network := normalizeNetwork(req.Network)
	if !isSupportedNetwork(network) {
		http.Error(w, "unsupported Gno network; only onyx is supported for this backend", http.StatusBadRequest)
		return
	}

	if strings.TrimSpace(req.Name) == "" {
		http.Error(w, "contract name is required", http.StatusBadRequest)
		return
	}
	if strings.TrimSpace(req.Source) == "" {
		http.Error(w, "contract source is required", http.StatusBadRequest)
		return
	}
	if strings.TrimSpace(req.PackagePath) == "" {
		http.Error(w, "package path is required", http.StatusBadRequest)
		return
	}

	jobID := fmt.Sprintf("gno-%s-%d", network, time.Now().UnixNano())
	resp := ContractDeployResponse{
		JobID:       jobID,
		Status:      "queued",
		Network:     network,
		PackagePath: strings.TrimSpace(req.PackagePath),
		Message:     "Deployment request accepted. Next step is wallet signing and chain submission on the Gno Onyx network.",
		SubmittedAt: time.Now().UTC(),
	}

	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusAccepted)
	_ = json.NewEncoder(w).Encode(resp)
}

func (s *Server) handleGenerateContract(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store, no-cache, must-revalidate, private, max-age=0")
	w.Header().Set("Pragma", "no-cache")
	w.Header().Set("Expires", "0")

	if r.Method != http.MethodPost && r.Method != http.MethodOptions {
		w.Header().Set("Allow", "GET, POST, OPTIONS")
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if r.Method == http.MethodOptions {
		if !s.setCORSHeaders(w, r) {
			return
		}
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if !s.setCORSHeaders(w, r) {
		return
	}

	var req ContractGenerationRequest
	if err := decodeJSONBody(w, r, &req); err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			http.Error(w, "request body too large", http.StatusRequestEntityTooLarge)
			return
		}
		http.Error(w, fmt.Sprintf("invalid JSON: %v", err), http.StatusBadRequest)
		return
	}

	prompt := strings.TrimSpace(req.Prompt)
	if prompt == "" {
		prompt = strings.TrimSpace(req.Requirements)
	}
	if prompt == "" {
		http.Error(w, "prompt is required", http.StatusBadRequest)
		return
	}

	network := normalizeNetwork(req.Network)
	if !isSupportedNetwork(network) {
		http.Error(w, "unsupported Gno network; only onyx is supported for this backend", http.StatusBadRequest)
		return
	}

	packagePath := strings.TrimSpace(req.PackagePath)
	if packagePath == "" {
		packagePath = "gno.land/r/demo/" + strings.TrimSpace(req.Name)
	}

	request := Request{
		Provider: strings.TrimSpace(req.Provider),
		APIKey:   strings.TrimSpace(req.APIKey),
		Model:    strings.TrimSpace(req.Model),
		Prompt:   buildContractAuthoringPrompt(prompt),
	}
	if request.Provider == "" {
		request.Provider = "claude"
	}

	response, err := Execute(r.Context(), request)
	if err != nil {
		http.Error(w, fmt.Sprintf("generate contract: %v", err), http.StatusBadRequest)
		return
	}

	contractResponse := ContractGenerationResponse{
		Status:      "generated",
		Network:     network,
		Name:        strings.TrimSpace(req.Name),
		PackagePath: packagePath,
		Prompt:      prompt,
		Source:      response.Message,
		Message:     "Contract source was generated with Cosmic Bull reuse guidance and Gno test expectations.",
	}

	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	_ = json.NewEncoder(w).Encode(contractResponse)
}

func (s *Server) handleChat(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store, no-cache, must-revalidate, private, max-age=0")
	w.Header().Set("Pragma", "no-cache")
	w.Header().Set("Expires", "0")
	if r.Method != http.MethodPost && r.Method != http.MethodOptions {
		w.Header().Set("Allow", "GET, POST, OPTIONS")
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if r.Method == http.MethodOptions {
		if !s.setCORSHeaders(w, r) {
			return
		}
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if !s.setCORSHeaders(w, r) {
		return
	}

	var req Request
	if err := decodeJSONBody(w, r, &req); err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			http.Error(w, "request body too large", http.StatusRequestEntityTooLarge)
			return
		}
		http.Error(w, fmt.Sprintf("invalid JSON: %v", err), http.StatusBadRequest)
		return
	}

	if strings.TrimSpace(req.Provider) == "" {
		if v := r.URL.Query().Get("provider"); v != "" {
			req.Provider = v
		}
	}
	if strings.TrimSpace(req.Model) == "" {
		if v := r.URL.Query().Get("model"); v != "" {
			req.Model = v
		}
	}

	if s.Handler == nil {
		s.Handler = DefaultHandler()
	}
	resp, err := s.Handler(r.Context(), req)
	if err != nil {
		w.Header().Set("Content-Type", "application/json")
		setNoStoreHeaders(w)
		w.WriteHeader(http.StatusBadRequest)
		_ = json.NewEncoder(w).Encode(Response{Error: err.Error()})
		return
	}

	w.Header().Set("Content-Type", "application/json")
	setNoStoreHeaders(w)
	_ = json.NewEncoder(w).Encode(resp)
}

// Execute runs the MCP + model loop for a single website request.
func Execute(ctx context.Context, req Request) (Response, error) {
	prompt := req.normalizePrompt()
	if prompt == "" {
		return Response{}, errors.New("prompt is required")
	}
	if shouldUseContractAuthoringPrompt(prompt) {
		prompt = buildContractAuthoringPrompt(prompt)
	} else {
		prompt = buildNubiaWorkflowPrompt(prompt)
	}

	cfg := llm.ProviderConfig{
		Name:   strings.TrimSpace(req.Provider),
		APIKey: strings.TrimSpace(req.APIKey),
		Model:  strings.TrimSpace(req.Model),
	}
	if err := cfg.Validate(); err != nil {
		return Response{}, err
	}

	binaryPath, err := mcp.ResolveGnomcpBinary()
	if err != nil {
		return Response{}, err
	}

	client, err := mcp.Connect(ctx, binaryPath)
	if err != nil {
		return Response{}, err
	}
	defer func() { _ = client.Close() }()

	toolList, err := client.Tools(ctx)
	if err != nil {
		return Response{}, err
	}
	if len(toolList) == 0 {
		return Response{}, errors.New("gnomcp returned zero tools")
	}

	var provider llm.Provider
	switch strings.ToLower(strings.TrimSpace(cfg.Name)) {
	case "claude", "anthropic":
		provider = claude.Provider{APIKey: cfg.APIKey, Model: cfg.Model}
	case "openai", "gpt", "gpt-6":
		openAIProvider, err := openaiprovider.OpenAIProvider(cfg.APIKey, cfg.Model, "")
		if err != nil {
			return Response{}, err
		}
		provider = openAIProvider
	case "quavence", "qvnc":
		quavenceProvider, err := openaiprovider.QuavenceProvider(cfg.APIKey, cfg.Model)
		if err != nil {
			return Response{}, err
		}
		provider = quavenceProvider
	default:
		return Response{}, fmt.Errorf("unsupported provider: %s", cfg.Name)
	}

	modelTools := make([]llm.Tool, 0, len(toolList))
	for _, tool := range toolList {
		modelTools = append(modelTools, llm.Tool{
			Name:        tool.Name,
			Description: tool.Description,
			InputSchema: tool.InputSchema,
		})
	}

	switch typedProvider := provider.(type) {
	case claude.Provider:
		return executeClaudeLoop(ctx, typedProvider, prompt, modelTools, client)
	case openaiprovider.Provider:
		text, err := typedProvider.Chat(ctx, prompt, modelTools, client, DefaultMaxToolTurns)
		if err != nil {
			return Response{}, err
		}
		return Response{Message: text}, nil
	default:
		return Response{}, fmt.Errorf("unsupported provider implementation: %T", provider)
	}
}

func executeClaudeLoop(ctx context.Context, provider claude.Provider, prompt string, modelTools []llm.Tool, client *mcp.Client) (Response, error) {
	anthropicClient := provider.Client()
	messages := []anthropic.MessageParam{anthropic.NewUserMessage(anthropic.NewTextBlock(prompt))}

	for turn := 0; turn < DefaultMaxToolTurns; turn++ {
		resp, err := anthropicClient.Messages.New(ctx, anthropic.MessageNewParams{
			Model:     provider.Name(),
			MaxTokens: 4096,
			Messages:  messages,
			Tools:     provider.ConvertTools(modelTools).([]anthropic.ToolUnionParam),
		})
		if err != nil {
			return Response{}, fmt.Errorf("call anthropic messages API: %w", err)
		}

		assistantBlocks := make([]anthropic.ContentBlockParamUnion, 0, len(resp.Content))
		toolResultBlocks := make([]anthropic.ContentBlockParamUnion, 0)
		madeToolCall := false
		assistantText := strings.Builder{}

		for _, block := range resp.Content {
			assistantBlocks = append(assistantBlocks, block.ToParam())
			switch block.Type {
			case "text":
				assistantText.WriteString(block.Text)
			case "tool_use":
				madeToolCall = true
				call := llm.ToolCall{ID: block.ID, Name: block.Name, Input: map[string]any{}}
				if len(block.Input) > 0 && string(block.Input) != "null" {
					if err := json.Unmarshal(block.Input, &call.Input); err != nil {
						toolResultBlocks = append(toolResultBlocks, anthropic.NewToolResultBlock(block.ID, fmt.Sprintf("Tool %s failed: %v", block.Name, err), true))
						continue
					}
				}
				resultText, err := provider.ExecuteTool(ctx, client, call)
				if err != nil {
					toolResultBlocks = append(toolResultBlocks, anthropic.NewToolResultBlock(block.ID, fmt.Sprintf("Tool %s failed: %v", block.Name, err), true))
					continue
				}
				toolResultBlocks = append(toolResultBlocks, anthropic.NewToolResultBlock(block.ID, resultText, false))
			}
		}

		if !madeToolCall {
			text := strings.TrimSpace(assistantText.String())
			if text == "" {
				for _, block := range resp.Content {
					text += block.Text
				}
				text = strings.TrimSpace(text)
			}
			if text == "" {
				return Response{Message: "No response returned."}, nil
			}
			return Response{Message: text}, nil
		}

		messages = append(
			messages,
			anthropic.NewAssistantMessage(assistantBlocks...),
			anthropic.NewUserMessage(toolResultBlocks...),
		)
	}

	return Response{}, fmt.Errorf("exceeded tool loop limit of %d turns", DefaultMaxToolTurns)
}

// GnoExecutionRequest describes a source package to build, test, or preview.
type GnoExecutionRequest struct {
	Name   string `json:"name"`
	Source string `json:"source"`
}

func (s *Server) decodeGnoExecution(w http.ResponseWriter, r *http.Request) (GnoExecutionRequest, bool) {
	setNoStoreHeaders(w)
	if r.Method != http.MethodPost && r.Method != http.MethodOptions {
		w.Header().Set("Allow", "GET, POST, OPTIONS")
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return GnoExecutionRequest{}, false
	}
	if r.Method == http.MethodOptions {
		if !s.setCORSHeaders(w, r) {
			return GnoExecutionRequest{}, false
		}
		w.WriteHeader(http.StatusNoContent)
		return GnoExecutionRequest{}, false
	}
	if !s.setCORSHeaders(w, r) {
		return GnoExecutionRequest{}, false
	}

	var req GnoExecutionRequest
	if err := decodeJSONBody(w, r, &req); err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			http.Error(w, "request body too large", http.StatusRequestEntityTooLarge)
			return GnoExecutionRequest{}, false
		}
		http.Error(w, fmt.Sprintf("invalid JSON: %v", err), http.StatusBadRequest)
		return GnoExecutionRequest{}, false
	}
	if strings.TrimSpace(req.Name) == "" {
		req.Name = "nubia-contract"
	}
	if strings.TrimSpace(req.Source) == "" {
		http.Error(w, "source is required", http.StatusBadRequest)
		return GnoExecutionRequest{}, false
	}
	return req, true
}

func writeGnoResult(w http.ResponseWriter, result gno.Result) {
	w.Header().Set("Content-Type", "application/json")
	if result.Status == "failed" {
		w.WriteHeader(http.StatusBadRequest)
	} else if result.Status == "unavailable" {
		w.WriteHeader(http.StatusServiceUnavailable)
	} else {
		w.WriteHeader(http.StatusOK)
	}
	_ = json.NewEncoder(w).Encode(result)
}

func (s *Server) handleGnoBuild(w http.ResponseWriter, r *http.Request) {
	req, ok := s.decodeGnoExecution(w, r)
	if ok {
		writeGnoResult(w, gno.Build(r.Context(), req.Name, req.Source))
	}
}

func (s *Server) handleGnoTest(w http.ResponseWriter, r *http.Request) {
	req, ok := s.decodeGnoExecution(w, r)
	if ok {
		writeGnoResult(w, gno.Test(r.Context(), req.Name, req.Source))
	}
}

func (s *Server) handleGnoPreview(w http.ResponseWriter, r *http.Request) {
	req, ok := s.decodeGnoExecution(w, r)
	if ok {
		writeGnoResult(w, gno.Preview(r.Context(), req.Name, req.Source))
	}
}
