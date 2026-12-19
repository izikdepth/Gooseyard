package api

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"Gooseyard/claude"
	"Gooseyard/deepseek"
	"Gooseyard/gemini"
	"Gooseyard/gno"
	"Gooseyard/groq"
	"Gooseyard/llm"
	"Gooseyard/mcp"
	"Gooseyard/ollama"
	openaiprovider "Gooseyard/openai"
)

const DefaultMaxToolTurns = 10
const DefaultGnoNetwork = "onyx-1"
const maxRequestBodySize int64 = 1 << 20

// supportedGnoNetworks matches chainRPCConfig in chain_rpc.go; aliases are
// normalized by normalizeNetwork below.
var supportedGnoNetworks = map[string]struct{}{
	"onyx-1":    {},
	"gnoland-1": {},
}

// ContractDeployRequest is the JSON payload used to queue a contract deployment request.
type ContractDeployRequest struct {
	Network     string `json:"network"`
	Name        string `json:"name"`
	PackagePath string `json:"package_path"`
	Source      string `json:"source"`
	Sender      string `json:"sender"`
	GasWanted   string `json:"gas_wanted"`
	GasFee      string `json:"gas_fee"`
	Memo        string `json:"memo"`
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

// ContractGenerationContext carries project context that the client explicitly supplies.
type ContractGenerationContext struct {
	Files     []GenerationContextFile `json:"files,omitempty"`
	Selection *GenerationSelection    `json:"selection,omitempty"`
	Findings  []GenerationFinding     `json:"findings,omitempty"`
}

type GenerationContextFile struct {
	Path    string `json:"path"`
	Content string `json:"content"`
}

type GenerationSelection struct {
	Path      string `json:"path"`
	StartLine int    `json:"startLine"`
	EndLine   int    `json:"endLine"`
	Text      string `json:"text"`
}

type GenerationFinding struct {
	ID        string `json:"id"`
	Severity  string `json:"severity"`
	Path      string `json:"path"`
	StartLine int    `json:"startLine"`
	EndLine   int    `json:"endLine"`
	Message   string `json:"message"`
}

// ContractGenerationRequest defines a prompt-driven contract-generation job.
type ContractGenerationRequest struct {
	Network      string                     `json:"network"`
	Name         string                     `json:"name"`
	PackagePath  string                     `json:"package_path"`
	Prompt       string                     `json:"prompt"`
	Requirements string                     `json:"requirements"`
	Provider     string                     `json:"provider"`
	APIKey       string                     `json:"api_key"`
	Model        string                     `json:"model"`
	Mode         string                     `json:"mode,omitempty"`
	Context      *ContractGenerationContext `json:"context,omitempty"`
	// Discover defaults to true: the MCP-informed planning phase runs before
	// code generation. Set false to generate directly from the prompt.
	Discover *bool `json:"discover,omitempty"`
	// AutoTest defaults to true: run gno test on the generated files and
	// return the result in the response.
	AutoTest          *bool                  `json:"auto_test,omitempty"`
	FallbackModels    []string               `json:"fallback_models,omitempty"`
	FallbackProviders []llm.ProviderFallback `json:"fallback_providers,omitempty"`
	AutoSwitch        *bool                  `json:"auto_switch,omitempty"`
}

// ContractFixRequest asks the AI to fix one supplied file from an audit
// finding or a test failure. It reuses the edit-mode generation pipeline.
type ContractFixRequest struct {
	Network           string                 `json:"network"`
	PackagePath       string                 `json:"package_path"`
	Path              string                 `json:"path"`
	Source            string                 `json:"source"`
	AffectedCode      string                 `json:"affected_code,omitempty"`
	StartLine         int                    `json:"start_line,omitempty"`
	EndLine           int                    `json:"end_line,omitempty"`
	Finding           *GenerationFinding     `json:"finding,omitempty"`
	TestFailure       string                 `json:"test_failure,omitempty"`
	Instruction       string                 `json:"instruction,omitempty"`
	Provider          string                 `json:"provider"`
	APIKey            string                 `json:"api_key"`
	Model             string                 `json:"model"`
	FallbackModels    []string               `json:"fallback_models,omitempty"`
	FallbackProviders []llm.ProviderFallback `json:"fallback_providers,omitempty"`
	AutoSwitch        *bool                  `json:"auto_switch,omitempty"`
}

// GenerationOperation is one complete file operation returned by the model.
type GenerationOperation struct {
	Op      string `json:"op"`
	Path    string `json:"path"`
	NewPath string `json:"newPath,omitempty"`
	Content string `json:"content,omitempty"`
	Reason  string `json:"reason"`
}

type GenerationDiagnostic struct {
	Path     string `json:"path"`
	Line     int    `json:"line"`
	Severity string `json:"severity"`
	Message  string `json:"message"`
}

// ContractGenerationResponse is the v2 response while retaining transition fields.
type ContractGenerationResponse struct {
	Version          int                    `json:"version"`
	Status           string                 `json:"status"`
	Network          string                 `json:"network"`
	Name             string                 `json:"name,omitempty"`
	PackagePath      string                 `json:"package_path,omitempty"`
	Prompt           string                 `json:"prompt,omitempty"`
	Message          string                 `json:"message,omitempty"`
	Summary          string                 `json:"summary"`
	Analysis         string                 `json:"analysis,omitempty"`
	Operations       []GenerationOperation  `json:"operations"`
	Warnings         []string               `json:"warnings"`
	Diagnostics      []GenerationDiagnostic `json:"diagnostics"`
	Test             *gno.Result            `json:"test,omitempty"`
	Source           string                 `json:"source,omitempty"` // Deprecated: transition field; use operations.
	Tests            string                 `json:"tests,omitempty"`  // Deprecated: transition field; use operations.
	SwitchedProvider string                 `json:"switched_provider,omitempty"`
	SwitchedModel    string                 `json:"switched_model,omitempty"`
	SwitchNotice     string                 `json:"switch_notice,omitempty"`
}

// Request is the JSON payload the website sends to the model API.
// The key is never persisted by the backend; it is only used for the current request.
type Request struct {
	Provider          string                 `json:"provider"`
	APIKey            string                 `json:"api_key"`
	Model             string                 `json:"model"`
	FallbackModels    []string               `json:"fallback_models,omitempty"`
	FallbackProviders []llm.ProviderFallback `json:"fallback_providers,omitempty"`
	AutoSwitch        *bool                  `json:"auto_switch,omitempty"`
	Network           string                 `json:"network,omitempty"`
	Prompt            string                 `json:"prompt"`
	Message           string                 `json:"message"`
	Text              string                 `json:"text"`
	Discover          bool                   `json:"discover,omitempty"`
	UserPrompt        string                 `json:"user_prompt,omitempty"`
	PackagePath       string                 `json:"package_path,omitempty"`
	Mode              string                 `json:"mode,omitempty"`
	EditContext       string                 `json:"-"`
	DiscoveryContext  string                 `json:"-"`
	DisableTools      bool                   `json:"-"`
	DisableAuthoring  bool                   `json:"-"`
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

// Response is the JSON body returned to the website.
type Response struct {
	Message          string `json:"message,omitempty"`
	Error            string `json:"error,omitempty"`
	Analysis         string `json:"analysis,omitempty"`
	SwitchedProvider string `json:"switched_provider,omitempty"`
	SwitchedModel    string `json:"switched_model,omitempty"`
	SwitchNotice     string `json:"switch_notice,omitempty"`
}

// Handler executes a model request and returns the final assistant message.
type Handler func(context.Context, Request) (Response, error)

// StreamChunk is one provider text chunk.
type StreamChunk struct {
	File  string `json:"file,omitempty"`
	Text  string `json:"text"`
	Index int    `json:"index"`
}

type StreamHandler func(context.Context, Request, func(StreamChunk) error) (Response, error)

// Server exposes the API over HTTP.
type Server struct {
	Addr              string
	Handler           Handler
	StreamHandler     StreamHandler
	verifyFunc        func(context.Context, string, []GenerationOperation) verificationOutcome
	repairCompleteFn  func(context.Context, llm.ProviderConfig, string) (string, error)
	AllowedOrigins    []string
	FrontendDir       string
	RPCHTTPClient     *http.Client
	generateMu        sync.Mutex
	generateHits      map[string][]time.Time
	apiLimitMu        sync.Mutex
	apiHits           map[string][]time.Time
	activeHeavyMu     sync.Mutex
	activeHeavyByIP   map[string]int
	activeHeavyGlobal int
}

func DefaultHandler() Handler {
	return func(ctx context.Context, req Request) (Response, error) {
		return Execute(ctx, req)
	}
}

type chatStreamProvider interface {
	llm.Provider
	Complete(context.Context, string) (string, error)
	Chat(context.Context, string, []llm.Tool, *mcp.Client, int) (string, error)
	StreamText(context.Context, string, func(string) error) (string, error)
}

func usesCompactPrompt(provider llm.Provider) bool {
	switch p := provider.(type) {
	case gemini.Provider:
		return p.CompactPrompt
	case deepseek.Provider:
		return p.CompactPrompt
	case ollama.Provider:
		return p.CompactPrompt
	case groq.Provider:
		return p.CompactPrompt
	case openaiprovider.Provider:
		return p.CompactPrompt
	default:
		return false
	}
}

// ResolveProvider instantiates the configured LLM client from preset name and credentials.
func ResolveProvider(cfg llm.ProviderConfig) (llm.Provider, error) {
	switch strings.ToLower(strings.TrimSpace(cfg.Name)) {
	case "claude", "anthropic":
		return claude.Provider{APIKey: cfg.APIKey, Model: cfg.Model}, nil
	case "openai", "gpt", "gpt-6":
		return openaiprovider.OpenAIProvider(cfg.APIKey, cfg.Model, "")
	case "quavence", "qvnc":
		return openaiprovider.QuavenceProvider(cfg.APIKey, cfg.Model)
	case "ollama":
		return ollama.NewProvider(cfg.APIKey, cfg.Model, "")
	case "gemini", "google":
		return gemini.NewProvider(cfg.APIKey, cfg.Model, "")
	case "groq":
		return groq.NewProvider(cfg.APIKey, cfg.Model, "")
	case "openrouter":
		return openaiprovider.OpenRouterProvider(cfg.APIKey, cfg.Model, "")
	case "deepseek":
		return deepseek.NewProvider(cfg.APIKey, cfg.Model, "")
	default:
		return nil, fmt.Errorf("unsupported provider: %s", cfg.Name)
	}
}

// DefaultStreamHandler streams supported providers directly with automatic
// ranked model + backup provider failover.
func withFastMode(provider llm.Provider, fast bool) llm.Provider {
	if !fast {
		return provider
	}
	switch p := provider.(type) {
	case claude.Provider:
		p.FastMode = true
		return p
	case openaiprovider.Provider:
		p.FastMode = true
		return p
	case deepseek.Provider:
		p.FastMode = true
		return p
	case groq.Provider:
		p.FastMode = true
		return p
	case ollama.Provider:
		p.FastMode = true
		return p
	case gemini.Provider:
		p.FastMode = true
		return p
	default:
		return provider
	}
}

func DefaultStreamHandler() StreamHandler {
	return func(ctx context.Context, req Request, onChunk func(StreamChunk) error) (Response, error) {
		prompt := req.normalizePrompt()
		if prompt == "" {
			return Response{}, errors.New("prompt is required")
		}
		targets := buildProviderFailoverQueue(req)
		if len(targets) == 0 {
			return Response{}, errors.New("provider is required")
		}
		primaryCfg := llm.ProviderConfig{Name: targets[0].Provider, APIKey: targets[0].APIKey, Model: req.Model}
		if err := primaryCfg.Validate(); err != nil {
			validAny := false
			for _, t := range targets {
				if (llm.ProviderConfig{Name: t.Provider, APIKey: t.APIKey}).Validate() == nil {
					validAny = true
					break
				}
			}
			if !validAny {
				return Response{}, err
			}
		}

		resp, summary, err := executeAttemptWithFailover(ctx, targets, func(attemptCtx context.Context, target providerAttemptTarget, model string) (Response, bool, error) {
			cfg := llm.ProviderConfig{Name: target.Provider, APIKey: target.APIKey, Model: model}
			if vErr := cfg.Validate(); vErr != nil {
				return Response{}, false, vErr
			}
			provider, providerErr := ResolveProvider(cfg)
			if providerErr != nil {
				return Response{}, false, providerErr
			}
			provider = withFastMode(provider, req.DisableTools || strings.EqualFold(req.Mode, "fix"))
			emitted := false
			seq := 0
			next := func(text string) error {
				if text != "" {
					emitted = true
				}
				seq++
				return onChunk(StreamChunk{Text: text, Index: seq})
			}
			var full string
			var callErr error
			switch typed := provider.(type) {
			case claude.Provider:
				full, callErr = typed.StreamText(attemptCtx, prompt, next)
			case chatStreamProvider:
				attemptReq := req
				attemptReq.Provider = target.Provider
				attemptReq.Model = model
				streamPrompt := prompt
				if usesCompactPrompt(typed) || strings.EqualFold(strings.TrimSpace(cfg.Name), "openai") {
					streamPrompt = compactStreamPromptForRequest(attemptReq, prompt)
				}
				full, callErr = typed.StreamText(attemptCtx, streamPrompt, next)
			default:
				return Response{}, false, fmt.Errorf("unsupported provider: %s", cfg.Name)
			}
			if callErr != nil {
				return Response{}, emitted, fmt.Errorf("%s", redactTargetKeys(callErr.Error(), targets))
			}
			return Response{Message: strings.TrimSpace(full)}, emitted, nil
		})
		if err != nil {
			return Response{}, errors.New(redactTargetKeys(err.Error(), targets))
		}
		if summary.Switched {
			resp.SwitchedProvider = summary.ResolvedProvider
			resp.SwitchedModel = summary.ResolvedModel
			resp.SwitchNotice = summary.Notice
		}
		return resp, nil
	}
}

func New(handler Handler) *Server {
	if handler == nil {
		handler = DefaultHandler()
	}
	return &Server{
		Handler:        handler,
		StreamHandler:  DefaultStreamHandler(),
		AllowedOrigins: defaultAllowedOrigins(),
		generateHits:   make(map[string][]time.Time),
	}
}

func NewServer(handler Handler) *Server {
	return New(handler)
}

func Run(ctx context.Context, addr string, handler Handler) error {
	if handler == nil {
		handler = DefaultHandler()
	}
	writeTimeout := time.Duration(envInt("GOOSEYARD_HTTP_WRITE_TIMEOUT_SECONDS", 600)) * time.Second
	srv := New(handler)
	srv.FrontendDir = resolveFrontendDir()
	server := &http.Server{
		Addr:              addr,
		Handler:           srv,
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      writeTimeout,
		IdleTimeout:       60 * time.Second,
		MaxHeaderBytes:    1 << 20,
	}

	if ctx != nil {
		go func() {
			<-ctx.Done()
			shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			_ = server.Shutdown(shutdownCtx)
			_ = sharedMCPPool.Close()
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

func setSecurityHeaders(w http.ResponseWriter) {
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("X-Frame-Options", "DENY")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
	w.Header().Set("Content-Security-Policy", "frame-ancestors 'none'; object-src 'none'; base-uri 'self'")
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r == nil {
		http.Error(w, "request is required", http.StatusBadRequest)
		return
	}
	setSecurityHeaders(w)

	if s.FrontendDir != "" && (r.Method == http.MethodGet || r.Method == http.MethodHead) {
		if r.URL.Path == "/" && !strings.Contains(r.Header.Get("Accept"), "application/json") {
			s.serveFrontend(w, r)
			return
		}
		if !isAPIRoutePath(r.URL.Path) && s.tryServeFrontendAsset(w, r) {
			return
		}
	}

	if !s.allowAPIRequest(r) {
		w.Header().Set("Retry-After", "5")
		s.writeStructuredError(w, http.StatusTooManyRequests, "rate_limited", "Too many API requests from this client. Close extra tabs and retry shortly.")
		return
	}

	if r.Method != http.MethodHead &&
		r.Header.Get("Range") == "" &&
		r.URL.Query().Get("stream") != "1" &&
		r.URL.Path != "/api/assets/catalog" &&
		r.URL.Path != "/assets/catalog" &&
		!strings.Contains(r.Header.Get("Accept"), "text/event-stream") &&
		strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") {
		gzw := newGzipAPIResponseWriter(w)
		defer gzw.Close()
		w = gzw
	}

	switch r.URL.Path {
	case "/health", "/api/health":
		s.handleHealth(w, r)
		return
	case "/":
		if s.FrontendDir != "" && !strings.Contains(r.Header.Get("Accept"), "application/json") {
			s.serveFrontend(w, r)
			return
		}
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
	case "/api/contracts/fix", "/contracts/fix":
		s.handleFixContract(w, r)
		return
	case "/api/contracts/static-audit", "/contracts/static-audit":
		s.handleStaticAudit(w, r)
		return
	case "/api/providers/presets", "/providers/presets":
		s.handleProviderPresets(w, r)
		return
	case "/api/providers/models", "/providers/models":
		s.handleProviderModels(w, r)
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
	case "/chain/abi":
		s.handleChainABI(w, r)
		return
	case "/chain/eval":
		s.handleChainEval(w, r)
		return
	case "/fees/estimate":
		s.handleFeeEstimate(w, r)
		return
	case "/deploy/prepare":
		s.handleDeployPrepare(w, r)
		return
	case "/api/assets/catalog", "/assets/catalog":
		s.handleAssetCatalog(w, r)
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
		if s.FrontendDir != "" && (r.Method == http.MethodGet || r.Method == http.MethodHead) {
			if s.tryServeFrontendAsset(w, r) {
				return
			}
		}
		http.NotFound(w, r)
	}
}

func resolveFrontendDir() string {
	candidates := make([]string, 0, 3)
	if envDir := strings.TrimSpace(os.Getenv("GOOSEYARD_FRONTEND_DIR")); envDir != "" {
		candidates = append(candidates, envDir)
	}
	if cwd, err := os.Getwd(); err == nil {
		for dir := cwd; ; dir = filepath.Dir(dir) {
			candidates = append(candidates, filepath.Join(dir, "frontend"))
			parent := filepath.Dir(dir)
			if parent == dir {
				break
			}
		}
	}
	if exePath, err := os.Executable(); err == nil {
		candidates = append(candidates, filepath.Join(filepath.Dir(exePath), "frontend"))
	}
	for _, dir := range candidates {
		if info, err := os.Stat(filepath.Join(dir, "index.html")); err == nil && !info.IsDir() {
			return dir
		}
	}
	return ""
}

func (s *Server) serveFrontend(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	setNoStoreHeaders(w)
	indexPath := filepath.Join(s.FrontendDir, "index.html")
	if info, err := os.Stat(indexPath); err == nil && !info.IsDir() {
		serveAssetMaybeGzip(w, r, indexPath, info)
		return
	}
	http.ServeFile(w, r, indexPath)
}

func isAPIRoutePath(urlPath string) bool {
	if strings.HasPrefix(urlPath, "/api/") || strings.HasPrefix(urlPath, "/chain/") {
		return true
	}
	switch urlPath {
	case "/health", "/chat", "/contracts/deploy", "/contracts/generate", "/contracts/fix",
		"/contracts/static-audit", "/providers/presets", "/providers/models",
		"/gno/build", "/gno/test", "/gno/preview", "/fees/estimate", "/deploy/prepare", "/assets/catalog":
		return true
	}
	return false
}

func (s *Server) tryServeFrontendAsset(w http.ResponseWriter, r *http.Request) bool {
	urlPath := r.URL.Path
	if urlPath == "/frontend" {
		http.Redirect(w, r, "/", http.StatusMovedPermanently)
		return true
	}
	if strings.HasPrefix(urlPath, "/frontend/") {
		urlPath = strings.TrimPrefix(urlPath, "/frontend")
	}
	if urlPath == "/" || urlPath == "" {
		s.serveFrontend(w, r)
		return true
	}
	cleaned := path.Clean("/" + urlPath)
	rel := strings.TrimPrefix(cleaned, "/")
	if rel == "" || strings.HasPrefix(rel, "..") {
		return false
	}
	full := filepath.Join(s.FrontendDir, filepath.FromSlash(rel))
	rootAbs, err1 := filepath.Abs(s.FrontendDir)
	fullAbs, err2 := filepath.Abs(full)
	if err1 != nil || err2 != nil || (fullAbs != rootAbs && !strings.HasPrefix(fullAbs, rootAbs+string(filepath.Separator))) {
		return false
	}
	info, err := os.Stat(fullAbs)
	if err != nil {
		return false
	}
	if info.IsDir() {
		index := filepath.Join(fullAbs, "index.html")
		idxInfo, idxErr := os.Stat(index)
		if idxErr != nil || idxInfo.IsDir() {
			return false
		}
		setNoStoreHeaders(w)
		serveAssetMaybeGzip(w, r, index, idxInfo)
		return true
	}
	if r.URL.Query().Get("v") != "" {
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	} else {
		lowerRel := strings.ToLower(rel)
		if strings.HasSuffix(lowerRel, ".js") || strings.HasSuffix(lowerRel, ".mjs") || strings.HasSuffix(lowerRel, ".css") {
			w.Header().Set("Cache-Control", "no-cache")
		}
	}
	serveAssetMaybeGzip(w, r, fullAbs, info)
	return true
}

func isCompressibleAsset(ext string) bool {
	switch strings.ToLower(ext) {
	case ".js", ".mjs", ".css", ".html", ".json", ".svg":
		return true
	default:
		return false
	}
}

type cachedStaticAsset struct {
	modTimeNano int64
	size        int64
	contentType string
	etag        string
	raw         []byte
	gzipped     []byte
}

const maxCachedAssetBytes = 2 << 20

var (
	staticAssetCache      sync.Map
	staticAssetCacheCount atomic.Int64
	gzipWriterPool        = sync.Pool{
		New: func() any {
			gz, _ := gzip.NewWriterLevel(io.Discard, gzip.BestSpeed)
			return gz
		},
	}
)

func loadOrBuildStaticAsset(fullPath string, info os.FileInfo) (*cachedStaticAsset, bool) {
	size := info.Size()
	if size <= 0 || size > maxCachedAssetBytes {
		return nil, false
	}
	modNano := info.ModTime().UnixNano()
	if v, ok := staticAssetCache.Load(fullPath); ok {
		entry := v.(*cachedStaticAsset)
		if entry.modTimeNano == modNano && entry.size == size {
			return entry, true
		}
	}

	data, err := os.ReadFile(fullPath)
	if err != nil {
		return nil, false
	}
	ext := filepath.Ext(fullPath)
	ct := mime.TypeByExtension(ext)
	if ct == "" {
		ct = http.DetectContentType(data)
	}
	var gzipped []byte
	if size >= 256 && isCompressibleAsset(ext) {
		var buf bytes.Buffer
		gz := gzipWriterPool.Get().(*gzip.Writer)
		gz.Reset(&buf)
		_, writeErr := gz.Write(data)
		closeErr := gz.Close()
		gzipWriterPool.Put(gz)
		if writeErr == nil && closeErr == nil && buf.Len() < len(data) {
			gzipped = buf.Bytes()
		}
	}
	etag := `W/"` + strconv.FormatInt(size, 10) + `-` + strconv.FormatInt(modNano, 36) + `"`
	entry := &cachedStaticAsset{
		modTimeNano: modNano,
		size:        size,
		contentType: ct,
		etag:        etag,
		raw:         data,
		gzipped:     gzipped,
	}
	if staticAssetCacheCount.Load() < 512 {
		if _, loaded := staticAssetCache.LoadOrStore(fullPath, entry); !loaded {
			staticAssetCacheCount.Add(1)
		}
	} else {
		staticAssetCache.Store(fullPath, entry)
	}
	return entry, true
}

func serveAssetMaybeGzip(w http.ResponseWriter, r *http.Request, fullPath string, info os.FileInfo) {
	if r.Header.Get("Range") != "" || info == nil {
		http.ServeFile(w, r, fullPath)
		return
	}
	entry, ok := loadOrBuildStaticAsset(fullPath, info)
	if !ok {
		http.ServeFile(w, r, fullPath)
		return
	}
	if entry.etag != "" {
		w.Header().Set("ETag", entry.etag)
		if r.Header.Get("If-None-Match") == entry.etag {
			w.WriteHeader(http.StatusNotModified)
			return
		}
	}
	if entry.contentType != "" {
		w.Header().Set("Content-Type", entry.contentType)
	}
	if len(entry.gzipped) > 0 && strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") {
		w.Header().Set("Content-Encoding", "gzip")
		w.Header().Set("Vary", "Accept-Encoding")
		w.Header().Set("Content-Length", strconv.Itoa(len(entry.gzipped)))
		w.WriteHeader(http.StatusOK)
		if r.Method != http.MethodHead {
			_, _ = w.Write(entry.gzipped)
		}
		return
	}
	w.Header().Set("Content-Length", strconv.Itoa(len(entry.raw)))
	w.WriteHeader(http.StatusOK)
	if r.Method != http.MethodHead {
		_, _ = w.Write(entry.raw)
	}
}

type gzipAPIResponseWriter struct {
	w           http.ResponseWriter
	statusCode  int
	wroteHeader bool
	bypass      bool
	gzipping    bool
	buf         bytes.Buffer
	gz          *gzip.Writer
}

func newGzipAPIResponseWriter(w http.ResponseWriter) *gzipAPIResponseWriter {
	return &gzipAPIResponseWriter{w: w, statusCode: http.StatusOK}
}

func (g *gzipAPIResponseWriter) Header() http.Header {
	return g.w.Header()
}

func (g *gzipAPIResponseWriter) shouldBypass() bool {
	h := g.w.Header()
	if h.Get("Content-Encoding") != "" {
		return true
	}
	ct := strings.ToLower(h.Get("Content-Type"))
	if strings.Contains(ct, "text/event-stream") {
		return true
	}
	return ct != "" && !strings.Contains(ct, "json") && !strings.HasPrefix(ct, "text/") && !strings.Contains(ct, "svg")
}

func (g *gzipAPIResponseWriter) WriteHeader(code int) {
	if g.wroteHeader {
		return
	}
	g.wroteHeader = true
	g.statusCode = code
	if g.shouldBypass() || code == http.StatusNoContent || code == http.StatusNotModified {
		g.bypass = true
		g.w.WriteHeader(code)
	}
}

func (g *gzipAPIResponseWriter) startGzip() {
	g.gzipping = true
	h := g.w.Header()
	h.Del("Content-Length")
	h.Set("Content-Encoding", "gzip")
	h.Add("Vary", "Accept-Encoding")
	g.w.WriteHeader(g.statusCode)
	gz := gzipWriterPool.Get().(*gzip.Writer)
	gz.Reset(g.w)
	g.gz = gz
}

func (g *gzipAPIResponseWriter) Write(p []byte) (int, error) {
	if !g.wroteHeader {
		g.WriteHeader(http.StatusOK)
	}
	if g.bypass {
		return g.w.Write(p)
	}
	if g.gzipping {
		return g.gz.Write(p)
	}
	if g.buf.Len()+len(p) < 512 {
		return g.buf.Write(p)
	}
	g.startGzip()
	if g.buf.Len() > 0 {
		if _, err := g.gz.Write(g.buf.Bytes()); err != nil {
			return 0, err
		}
		g.buf.Reset()
	}
	return g.gz.Write(p)
}

func (g *gzipAPIResponseWriter) Flush() {
	if !g.wroteHeader {
		g.WriteHeader(http.StatusOK)
	}
	if g.bypass {
		if f, ok := g.w.(http.Flusher); ok {
			f.Flush()
		}
		return
	}
	if g.gzipping && g.gz != nil {
		_ = g.gz.Flush()
	} else if g.buf.Len() > 0 {
		g.bypass = true
		g.w.WriteHeader(g.statusCode)
		_, _ = g.w.Write(g.buf.Bytes())
		g.buf.Reset()
	}
	if f, ok := g.w.(http.Flusher); ok {
		f.Flush()
	}
}

func (g *gzipAPIResponseWriter) Close() {
	if g.gzipping && g.gz != nil {
		_ = g.gz.Close()
		gzipWriterPool.Put(g.gz)
		g.gz = nil
		return
	}
	if !g.bypass && g.wroteHeader && g.statusCode != http.StatusNoContent && g.statusCode != http.StatusNotModified {
		g.w.WriteHeader(g.statusCode)
		if g.buf.Len() > 0 {
			_, _ = g.w.Write(g.buf.Bytes())
			g.buf.Reset()
		}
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

func isAllowedHostHeader(host string) bool {
	allowed := strings.TrimSpace(os.Getenv("ALLOWED_HOSTS"))
	if allowed == "" {
		return true
	}
	for _, entry := range strings.Split(allowed, ",") {
		if strings.EqualFold(strings.TrimSpace(entry), host) {
			return true
		}
	}
	return false
}

func isSameOrigin(origin, host string) bool {
	if origin == "" || host == "" || !isAllowedHostHeader(host) {
		return false
	}
	u, err := url.Parse(origin)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return false
	}
	return strings.EqualFold(u.Host, host)
}

func (s *Server) setCORSHeaders(w http.ResponseWriter, r *http.Request) bool {
	origin := strings.TrimSpace(r.Header.Get("Origin"))
	w.Header().Set("Vary", "Origin")
	if origin == "" {
		return true
	}
	if isSameOrigin(origin, r.Host) {
		w.Header().Set("Access-Control-Allow-Origin", origin)
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization, Accept, X-Gooseyard-Client")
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
			w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization, Accept, X-Gooseyard-Client")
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
	switch value {
	case "", "onyx", "testnet":
		return "onyx-1"
	case "mainnet", "gno-mainnet":
		return "gnoland-1"
	}
	return value
}

func isSupportedNetwork(network string) bool {
	_, ok := supportedGnoNetworks[normalizeNetwork(network)]
	return ok
}

// Execute runs the pooled MCP + model loop for a single website request,
// switching across ranked models and backup providers automatically.
func Execute(ctx context.Context, req Request) (Response, error) {
	prompt := req.normalizePrompt()
	if prompt == "" {
		return Response{}, errors.New("prompt is required")
	}
	network := normalizeNetwork(req.Network)
	if !isSupportedNetwork(network) {
		network = DefaultGnoNetwork
	}
	rawUserPrompt := req.UserPrompt
	if rawUserPrompt == "" {
		rawUserPrompt = prompt
	}
	isAuthoring := !req.DisableAuthoring && shouldUseContractAuthoringPrompt(prompt)
	if isAuthoring {
		prompt = buildContractAuthoringPromptForNetwork(prompt, network, "")
	} else if !req.DisableAuthoring {
		prompt = buildGooseyardWorkflowPrompt(prompt)
	}

	targets := buildProviderFailoverQueue(req)
	if len(targets) == 0 {
		return Response{}, errors.New("provider is required")
	}

	userPrompt := req.normalizePrompt()
	isAudit := isSecurityAuditPrompt(userPrompt)

	var client *mcp.Client
	var modelTools []llm.Tool
	if !req.DisableTools {
		var mcpErr error
		client, mcpErr = sharedMCPPool.acquire(ctx)
		if mcpErr != nil {
			fmt.Fprintf(os.Stderr, "gooseyard: MCP unavailable (%v); continuing with embedded Cosmic Bull catalog\n", mcpErr)
		}
		if client != nil {
			toolList, toolsErr := client.Tools(ctx)
			if toolsErr == nil && len(toolList) > 0 {
				modelTools = make([]llm.Tool, 0, len(toolList))
				for _, tool := range toolList {
					modelTools = append(modelTools, llm.Tool{
						Name:        tool.Name,
						Description: tool.Description,
						InputSchema: tool.InputSchema,
					})
				}
			}
		}
	}

	auditToolHint := ""
	if isAudit && client != nil && len(modelTools) > 0 {
		auditToolHint = "\n\nConnected gooseyard-mcp tools (`gno_indexer_audit`, `gno_indexer_package_context`, `gno_indexer_function_details`, `gno_list_functions`) are available if you need to check imported packages or verify 8-rule Gno security findings. Still return ONLY the exact requested JSON response."
	}

	var claudeDiscoveryCache string
	var fullDiscoveryCache string
	var compactDiscoveryCache string

	resp, summary, err := executeAttemptWithFailover(ctx, targets, func(attemptCtx context.Context, target providerAttemptTarget, model string) (Response, bool, error) {
		cfg := llm.ProviderConfig{
			Name:   target.Provider,
			APIKey: target.APIKey,
			Model:  model,
		}
		if err := cfg.Validate(); err != nil {
			return Response{}, false, err
		}
		provider, err := ResolveProvider(cfg)
		if err != nil {
			return Response{}, false, err
		}
		provider = withFastMode(provider, req.DisableTools || strings.EqualFold(req.Mode, "fix") || isAudit)

		analysis := ""
		switch typedProvider := provider.(type) {
		case claude.Provider:
			basePrompt := prompt
			if isAuthoring {
				if claudeDiscoveryCache == "" {
					claudeDiscoveryCache = buildDiscoveryContext(attemptCtx, network, rawUserPrompt, client)
				}
				if claudeDiscoveryCache != "" {
					basePrompt = buildContractAuthoringPromptForNetwork(userPrompt, network, claudeDiscoveryCache)
				}
			} else if auditToolHint != "" {
				basePrompt += auditToolHint
			}
			if req.Discover {
				planCtx, planCancel := context.WithTimeout(attemptCtx, 150*time.Second)
				planText, planErr := runDiscoveryPhase(planCtx, typedProvider, network, rawUserPrompt, client)
				planCancel()
				if planErr != nil {
					fmt.Fprintf(os.Stderr, "gooseyard: discovery phase failed (%v); generating from the original prompt\n", planErr)
				} else {
					planText = stripThinkingBlocks(planText)
					analysis = truncateForResponse(planText, 2000)
					basePrompt += "\n\nAPPROVED BUILD PLAN (from the analysis phase — follow this plan):\n" + planText
				}
			}
			response, err := executeClaudeLoop(attemptCtx, typedProvider, basePrompt, modelTools, client)
			if err != nil {
				return Response{}, false, err
			}
			response.Analysis = analysis
			return response, false, nil
		case chatStreamProvider:
			planText := ""
			if req.Discover && isAuthoring {
				planCtx, planCancel := context.WithTimeout(attemptCtx, 150*time.Second)
				discovered, planErr := runDiscoveryPhase(planCtx, typedProvider, network, rawUserPrompt, client)
				planCancel()
				if planErr != nil {
					fmt.Fprintf(os.Stderr, "gooseyard: discovery phase failed (%v); generating from the original prompt\n", planErr)
				} else {
					planText = stripThinkingBlocks(discovered)
					analysis = truncateForResponse(planText, 2000)
				}
			}
			var finalPrompt string
			if !isAuthoring {
				if usesCompactPrompt(typedProvider) {
					finalPrompt = rawUserPrompt
				} else {
					finalPrompt = prompt
				}
				if auditToolHint != "" {
					finalPrompt += auditToolHint
				}
			} else if usesCompactPrompt(typedProvider) {
				if compactDiscoveryCache == "" {
					compactDiscoveryCache = buildCompactDiscoveryWithMCP(attemptCtx, network, rawUserPrompt, client, 1800, 1200)
				}
				finalPrompt = compactAuthoringPrompt(rawUserPrompt, planText, req.PackagePath, network, compactDiscoveryCache)
			} else {
				if fullDiscoveryCache == "" {
					fullDiscoveryCache = buildDiscoveryContext(attemptCtx, network, rawUserPrompt, client)
				}
				finalPrompt = buildContractAuthoringPromptForNetwork(userPrompt, network, fullDiscoveryCache)
				if planText != "" {
					finalPrompt += "\n\nAPPROVED BUILD PLAN:\n" + wrapUntrustedData("build_plan", planText)
				}
			}
			var text string
			if client != nil && len(modelTools) > 0 {
				text, err = typedProvider.Chat(attemptCtx, finalPrompt, modelTools, client, DefaultMaxToolTurns)
			} else {
				text, err = typedProvider.Complete(attemptCtx, finalPrompt)
			}
			if err != nil {
				return Response{}, false, err
			}
			return Response{Message: text, Analysis: analysis}, false, nil
		default:
			return Response{}, false, fmt.Errorf("unsupported provider implementation: %T", provider)
		}
	})
	if err != nil {
		return Response{}, errors.New(redactTargetKeys(err.Error(), targets))
	}
	if summary.Switched {
		resp.SwitchedProvider = summary.ResolvedProvider
		resp.SwitchedModel = summary.ResolvedModel
		resp.SwitchNotice = summary.Notice
	}
	return resp, nil
}
