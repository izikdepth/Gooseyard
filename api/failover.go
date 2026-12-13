package api

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"Gooseyard/llm"
)

const (
	defaultLimitCooldown = 60 * time.Second
	defaultAuthCooldown  = 5 * time.Minute
)

var retryAfterPattern = regexp.MustCompile(`(?i)retry[-_ ]?(?:after|in)[:\s]+(\d+)\s*s?`)

type cooldownStore struct {
	mu      sync.Mutex
	entries map[string]time.Time
}

var failoverCooldowns = &cooldownStore{
	entries: make(map[string]time.Time),
}

func cooldownKey(provider, apiKey, model string) string {
	sum := sha256.Sum256([]byte(strings.TrimSpace(apiKey)))
	return llm.NormalizeProviderKind(provider) + "|" + hex.EncodeToString(sum[:6]) + "|" + strings.ToLower(strings.TrimSpace(model))
}

func (c *cooldownStore) isActive(provider, apiKey, model string) bool {
	if c == nil || envInt("GOOSEYARD_FAILOVER_COOLDOWN", 1) != 1 {
		return false
	}
	k := cooldownKey(provider, apiKey, model)
	now := time.Now()
	c.mu.Lock()
	defer c.mu.Unlock()
	until, ok := c.entries[k]
	if !ok {
		return false
	}
	if now.After(until) {
		delete(c.entries, k)
		return false
	}
	return true
}

func (c *cooldownStore) mark(provider, apiKey, model string, kind llm.SwitchFailureKind, err error) {
	if c == nil || envInt("GOOSEYARD_FAILOVER_COOLDOWN", 1) != 1 {
		return
	}
	ttl := defaultLimitCooldown
	if kind == llm.FailureAuth {
		ttl = defaultAuthCooldown
	}
	if err != nil {
		if m := retryAfterPattern.FindStringSubmatch(err.Error()); len(m) == 2 {
			if secs, convErr := strconv.Atoi(m[1]); convErr == nil && secs > 0 && secs <= 600 {
				ttl = time.Duration(secs) * time.Second
			}
		}
	}
	k := cooldownKey(provider, apiKey, model)
	c.mu.Lock()
	c.entries[k] = time.Now().Add(ttl)
	c.mu.Unlock()
}

func (c *cooldownStore) clear(provider, apiKey, model string) {
	if c == nil {
		return
	}
	k := cooldownKey(provider, apiKey, model)
	c.mu.Lock()
	delete(c.entries, k)
	c.mu.Unlock()
}

// SwitchEvent describes a live model or provider switch emitted during execution.
type SwitchEvent struct {
	Phase      string `json:"phase"`
	Message    string `json:"message"`
	Provider   string `json:"provider,omitempty"`
	Model      string `json:"model,omitempty"`
	FromModel  string `json:"from_model,omitempty"`
	ResetDraft bool   `json:"reset_draft,omitempty"`
}

// SwitchSummary records whether failover switched away from the initial attempt.
type SwitchSummary struct {
	Switched         bool
	InitialProvider  string
	InitialModel     string
	ResolvedProvider string
	ResolvedModel    string
	Notice           string
}

type switchNotifierKey struct{}

// withSwitchNotifier attaches a per-request switch listener to ctx.
func withSwitchNotifier(ctx context.Context, fn func(SwitchEvent)) context.Context {
	if fn == nil {
		return ctx
	}
	return context.WithValue(ctx, switchNotifierKey{}, fn)
}

func notifySwitch(ctx context.Context, event SwitchEvent) {
	if fn, ok := ctx.Value(switchNotifierKey{}).(func(SwitchEvent)); ok && fn != nil {
		fn(event)
	}
}

type providerAttemptTarget struct {
	Provider string
	Label    string
	APIKey   string
	Models   []string
}

func isAutoSwitchEnabled(flag *bool) bool {
	if flag != nil {
		return *flag
	}
	return envInt("GOOSEYARD_AUTO_SWITCH", 1) == 1
}

func hasAnyValidCredential(provider, apiKey string, backups []llm.ProviderFallback, autoSwitch *bool) bool {
	if (llm.ProviderConfig{Name: provider, APIKey: apiKey}).Validate() == nil {
		return true
	}
	if !isAutoSwitchEnabled(autoSwitch) {
		return false
	}
	for _, b := range backups {
		if (llm.ProviderConfig{Name: b.Provider, APIKey: b.APIKey}).Validate() == nil {
			return true
		}
	}
	return false
}

func maxModelsPerProvider(hasBackupProviders bool) int {
	if v := envInt("GOOSEYARD_MAX_MODEL_ATTEMPTS", 0); v > 0 {
		return v
	}
	if hasBackupProviders {
		return 3
	}
	return 4
}

func providerDisplayName(provider, label string) string {
	if trimmed := strings.TrimSpace(label); trimmed != "" {
		return trimmed
	}
	switch llm.NormalizeProviderKind(provider) {
	case "claude":
		return "Claude"
	case "openai":
		return "ChatGPT"
	case "deepseek":
		return "DeepSeek"
	case "gemini":
		return "Gemini"
	case "groq":
		return "Groq"
	case "openrouter":
		return "OpenRouter"
	case "ollama":
		return "Ollama"
	case "quavence":
		return "Quavence"
	default:
		if trimmed := strings.TrimSpace(provider); trimmed != "" {
			return trimmed
		}
		return "AI provider"
	}
}

func candidateModelsFor(provider, primary string, customFallback []string, autoSwitch bool, capCount int) []string {
	if !autoSwitch {
		if m := strings.TrimSpace(primary); m != "" {
			return []string{m}
		}
		ranked := llm.DefaultRankedModels(provider)
		if len(ranked) > 0 {
			return []string{ranked[0]}
		}
		return []string{""}
	}
	ranked := llm.RankedModels(provider, primary, customFallback)
	if len(ranked) == 0 {
		return []string{""}
	}
	// Honor every explicit user custom fallback model, and cap preset additions cleanly.
	limit := capCount
	if minCustom := 1 + len(customFallback); minCustom > limit {
		limit = minCustom
	}
	if limit > 0 && len(ranked) > limit {
		return ranked[:limit]
	}
	return ranked
}

func buildProviderFailoverQueue(req Request) []providerAttemptTarget {
	autoSwitch := isAutoSwitchEnabled(req.AutoSwitch)
	hasValidBackup := false
	for _, fb := range req.FallbackProviders {
		p := strings.TrimSpace(fb.Provider)
		if p == "" {
			continue
		}
		if strings.TrimSpace(fb.APIKey) != "" || llm.AllowsEmptyAPIKey(p) {
			hasValidBackup = true
			break
		}
	}
	capModels := maxModelsPerProvider(autoSwitch && hasValidBackup)

	targets := make([]providerAttemptTarget, 0, 1+len(req.FallbackProviders))
	seenCred := make(map[string]struct{}, 1+len(req.FallbackProviders))

	primaryProvider := strings.TrimSpace(req.Provider)
	targets = append(targets, providerAttemptTarget{
		Provider: primaryProvider,
		Label:    providerDisplayName(primaryProvider, ""),
		APIKey:   strings.TrimSpace(req.APIKey),
		Models:   candidateModelsFor(primaryProvider, req.Model, req.FallbackModels, autoSwitch, capModels),
	})
	seenCred[llm.NormalizeProviderKind(primaryProvider)+"|"+strings.TrimSpace(req.APIKey)] = struct{}{}

	if !autoSwitch {
		return targets
	}

	for _, fb := range req.FallbackProviders {
		fbProvider := strings.TrimSpace(fb.Provider)
		fbKey := strings.TrimSpace(fb.APIKey)
		if fbProvider == "" {
			continue
		}
		if fbKey == "" && !llm.AllowsEmptyAPIKey(fbProvider) {
			continue
		}
		credKey := llm.NormalizeProviderKind(fbProvider) + "|" + fbKey
		if _, exists := seenCred[credKey]; exists {
			continue
		}
		seenCred[credKey] = struct{}{}
		targets = append(targets, providerAttemptTarget{
			Provider: fbProvider,
			Label:    providerDisplayName(fbProvider, fb.Label),
			APIKey:   fbKey,
			Models:   candidateModelsFor(fbProvider, fb.Model, fb.FallbackModels, true, capModels),
		})
	}
	return targets
}

func redactTargetKeys(raw string, targets []providerAttemptTarget) string {
	cleaned := raw
	for _, t := range targets {
		if t.APIKey != "" {
			cleaned = strings.ReplaceAll(cleaned, t.APIKey, "[redacted]")
		}
	}
	return cleaned
}

// executeAttemptWithFailover iterates over ranked providers and ranked models
// within each provider until one succeeds, skipping remaining models on a
// provider credential immediately on auth failures.
func executeAttemptWithFailover[T any](
	ctx context.Context,
	targets []providerAttemptTarget,
	runOne func(ctx context.Context, target providerAttemptTarget, model string) (T, bool, error),
) (T, SwitchSummary, error) {
	var zero T
	if len(targets) == 0 {
		return zero, SwitchSummary{}, fmt.Errorf("provider is required")
	}

	initialProvider := targets[0].Provider
	initialModel := ""
	if len(targets[0].Models) > 0 {
		initialModel = targets[0].Models[0]
	}

	var lastErr error
	var lastReason string
	var lastProvider string
	var lastModel string
	var needReset bool
	attemptCount := 0

	// Determine whether at least one candidate is NOT in cooldown; if every single
	// candidate is cooled down, bypass cooldown so the primary queue still runs.
	hasWarmCandidate := false
	for _, target := range targets {
		models := target.Models
		if len(models) == 0 {
			models = []string{""}
		}
		for _, model := range models {
			if !failoverCooldowns.isActive(target.Provider, target.APIKey, model) {
				hasWarmCandidate = true
				break
			}
		}
		if hasWarmCandidate {
			break
		}
	}

	// Pre-count warm candidates so multi-attempt queues reserve time for backups.
	totalCandidates := 0
	for _, target := range targets {
		models := target.Models
		if len(models) == 0 {
			models = []string{""}
		}
		for _, model := range models {
			if hasWarmCandidate && failoverCooldowns.isActive(target.Provider, target.APIKey, model) {
				continue
			}
			totalCandidates++
		}
	}

	for tIdx, target := range targets {
		models := target.Models
		if len(models) == 0 {
			models = []string{""}
		}
		for mIdx, model := range models {
			if hasWarmCandidate && failoverCooldowns.isActive(target.Provider, target.APIKey, model) {
				continue
			}
			if ctx.Err() != nil {
				if lastErr != nil {
					return zero, SwitchSummary{}, lastErr
				}
				return zero, SwitchSummary{}, ctx.Err()
			}
			if attemptCount > 0 {
				fromDesc := lastProvider
				if lastModel != "" {
					fromDesc += "/" + lastModel
				}
				toDesc := target.Label
				if model != "" {
					toDesc += " (" + model + ")"
				}
				reasonText := lastReason
				if reasonText == "" {
					reasonText = "cooldown or error"
				}
				msg := fmt.Sprintf("%s hit %s — switching to %s...", fromDesc, reasonText, toDesc)
				notifySwitch(ctx, SwitchEvent{
					Phase:      "switching",
					Message:    msg,
					Provider:   target.Provider,
					Model:      model,
					FromModel:  lastModel,
					ResetDraft: needReset,
				})
				needReset = false
			}

			attemptCount++
			attemptCtx := ctx
			var attemptCancel context.CancelFunc
			if remainingAttempts := totalCandidates - attemptCount; remainingAttempts > 0 {
				if deadline, hasDeadline := ctx.Deadline(); hasDeadline {
					rem := time.Until(deadline)
					if rem > 8*time.Second {
						slice := rem / 2
						if slice > 22*time.Second {
							slice = 22 * time.Second
						}
						if slice >= 5*time.Second {
							attemptCtx, attemptCancel = context.WithTimeout(ctx, slice)
						}
					}
				}
			}
			res, emittedOutput, err := runOne(attemptCtx, target, model)
			if attemptCancel != nil {
				attemptCancel()
			}
			if err == nil {
				failoverCooldowns.clear(target.Provider, target.APIKey, model)
				switched := tIdx > 0 || mIdx > 0
				summary := SwitchSummary{
					Switched:         switched,
					InitialProvider:  initialProvider,
					InitialModel:     initialModel,
					ResolvedProvider: target.Provider,
					ResolvedModel:    model,
				}
				if switched {
					summary.Notice = fmt.Sprintf(
						"Auto-switched AI from %s (%s) to %s (%s) after %s.",
						providerDisplayName(initialProvider, ""),
						nonEmptyOrDefault(initialModel, "default"),
						target.Label,
						nonEmptyOrDefault(model, "default"),
						nonEmptyOrDefault(lastReason, "previous model cooldown"),
					)
				}
				return res, summary, nil
			}

			lastErr = err
			lastProvider = target.Label
			lastModel = model
			if emittedOutput {
				needReset = true
			}

			kind, reason := llm.ClassifyProviderError(err)
			lastReason = reason
			if kind == llm.FailureCancelled {
				return zero, SwitchSummary{}, err
			}
			failoverCooldowns.mark(target.Provider, target.APIKey, model, kind, err)
			// Do not retry different models on the same broken credential.
			if kind == llm.FailureAuth {
				break
			}
		}
	}

	return zero, SwitchSummary{}, lastErr
}

func nonEmptyOrDefault(s, fallback string) string {
	if strings.TrimSpace(s) != "" {
		return strings.TrimSpace(s)
	}
	return fallback
}
