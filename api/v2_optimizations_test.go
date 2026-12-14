package api

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"Gooseyard/gno"
	"Gooseyard/llm"
)

func TestDeterministicUnusedImportCleanupAndSurgicalRepair(t *testing.T) {
	t.Setenv("GOOSEYARD_AUTO_TEST", "1")
	t.Setenv("GOOSEYARD_AUTO_REPAIR", "1")

	// 1. Unused import fixed deterministically in Go with 0 LLM repair calls.
	cleanServer := New(nil)
	cleanServer.StreamHandler = func(ctx context.Context, req Request, onChunk func(StreamChunk) error) (Response, error) {
		return Response{
			Message: `{"summary":"ok","operations":[{"op":"create","path":"dao/dao.gno","content":"package dao\n\nimport (\n\t\"strconv\"\n\t\"strings\"\n)\n\nfunc Ping() string { _ = \"strconv\"; return strings.TrimSpace(\"ok\") }","reason":"realm"}]}`,
		}, nil
	}
	cleanServer.verifyFunc = func(ctx context.Context, pkgPath string, ops []GenerationOperation) verificationOutcome {
		for _, op := range ops {
			if strings.Contains(op.Content, "\t\"strconv\"") {
				return verificationOutcome{
					Passed:     false,
					Diagnostic: `dao.gno:4:2: "strconv" imported and not used (code=gnoTypeCheckError)`,
				}
			}
		}
		return verificationOutcome{Passed: true, TestResult: &gno.Result{Status: "passed"}}
	}
	repairCalls := 0
	cleanServer.repairCompleteFn = func(ctx context.Context, cfg llm.ProviderConfig, prompt string) (string, error) {
		repairCalls++
		return "", errors.New("should not call LLM repair when deterministic fix suffices")
	}

	req := httptest.NewRequest(http.MethodPost, "/api/contracts/generate?stream=1", strings.NewReader(`{"network":"onyx-1","name":"dao","package_path":"gno.land/r/demo/dao","prompt":"ping","provider":"gemini","api_key":"k","discover":false,"auto_test":true}`))
	res := httptest.NewRecorder()
	cleanServer.handleGenerateContract(res, req)
	if repairCalls != 0 {
		t.Fatalf("expected 0 LLM repair calls for deterministic unused import cleanup, got %d", repairCalls)
	}
	if !strings.Contains(res.Body.String(), `"status":"passed"`) || !strings.Contains(res.Body.String(), `cleaned unused imports`) {
		t.Fatalf("expected deterministic cleanup warning + passed status, got:\n%s", res.Body.String())
	}

	// 2. Surgical single-file repair sends only failing file + passing file signatures and preserves passing file.
	surgicalServer := New(nil)
	passingBody := "package dao\n\nfunc HelperSecretMarker() int { return 42 }"
	surgicalServer.StreamHandler = func(ctx context.Context, req Request, onChunk func(StreamChunk) error) (Response, error) {
		payload, _ := json.Marshal(map[string]any{
			"summary": "two files",
			"operations": []GenerationOperation{
				{Op: "create", Path: "dao/dao.gno", Content: passingBody, Reason: "contract"},
				{Op: "create", Path: "tests/dao_test.gno", Content: "package dao\nfunc TestBad() { broken }", Reason: "tests"},
			},
		})
		return Response{Message: string(payload)}, nil
	}
	surgicalServer.verifyFunc = func(ctx context.Context, pkgPath string, ops []GenerationOperation) verificationOutcome {
		for _, op := range ops {
			if strings.Contains(op.Content, "broken") {
				return verificationOutcome{
					Passed:     false,
					Diagnostic: "dao_test.gno:2:19: undefined: broken",
				}
			}
		}
		return verificationOutcome{Passed: true, TestResult: &gno.Result{Status: "passed"}}
	}
	var seenSurgicalPrompt string
	surgicalServer.repairCompleteFn = func(ctx context.Context, cfg llm.ProviderConfig, prompt string) (string, error) {
		seenSurgicalPrompt = prompt
		return `{"summary":"fixed test","operations":[{"op":"update","path":"tests/dao_test.gno","content":"package dao\nimport \"testing\"\nfunc TestGood(t *testing.T) { _ = HelperSecretMarker() }","reason":"fixed test"}]}`, nil
	}

	req2 := httptest.NewRequest(http.MethodPost, "/api/contracts/generate?stream=1", strings.NewReader(`{"network":"onyx-1","name":"dao","package_path":"gno.land/r/demo/dao","prompt":"dao","provider":"gemini","api_key":"k","discover":false,"auto_test":true}`))
	res2 := httptest.NewRecorder()
	surgicalServer.handleGenerateContract(res2, req2)
	body2 := res2.Body.String()
	if !strings.Contains(seenSurgicalPrompt, "func HelperSecretMarker() int") {
		t.Fatalf("expected passing file signature summary in surgical repair prompt:\n%s", seenSurgicalPrompt)
	}
	if strings.Contains(seenSurgicalPrompt, "return 42") {
		t.Fatalf("did not expect passing file implementation body in surgical repair prompt:\n%s", seenSurgicalPrompt)
	}
	if !strings.Contains(body2, "HelperSecretMarker() int { return 42 }") || !strings.Contains(body2, `"status":"passed"`) {
		t.Fatalf("expected passing contract preserved + repaired test passed:\n%s", body2)
	}
}

func TestFailoverCooldownSkipsRateLimitedModelAndBypassWhenAllCooled(t *testing.T) {
	failoverCooldowns.clear("deepseek", "key-cd", "deepseek-chat")
	failoverCooldowns.clear("deepseek", "key-cd", "deepseek-reasoner")
	defer func() {
		failoverCooldowns.clear("deepseek", "key-cd", "deepseek-chat")
		failoverCooldowns.clear("deepseek", "key-cd", "deepseek-reasoner")
	}()

	var calls []string
	dsServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Model string `json:"model"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		calls = append(calls, body.Model)
		if body.Model == "deepseek-chat" {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusTooManyRequests)
			_, _ = w.Write([]byte(`{"error":{"message":"rate limit reached"}}`))
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"{\"findings\":[]}"}}]}`))
	}))
	defer dsServer.Close()
	t.Setenv("GOOSEYARD_DEEPSEEK_BASE_URL", dsServer.URL+"/v1")

	_, err := Execute(context.Background(), Request{
		Provider: "deepseek",
		APIKey:   "key-cd",
		Model:    "deepseek-chat",
		Prompt:   `Audit. Return {"findings":[]}`,
	})
	if err != nil {
		t.Fatalf("first call failed: %v", err)
	}
	// Second call must skip deepseek-chat directly due to cooldown and go straight to deepseek-reasoner.
	calls = nil
	_, err = Execute(context.Background(), Request{
		Provider: "deepseek",
		APIKey:   "key-cd",
		Model:    "deepseek-chat",
		Prompt:   `Audit. Return {"findings":[]}`,
	})
	if err != nil {
		t.Fatalf("second call failed: %v", err)
	}
	if len(calls) != 1 || calls[0] != "deepseek-reasoner" {
		t.Fatalf("expected cooldown to skip deepseek-chat cleanly and hit deepseek-reasoner directly, got %v", calls)
	}

	// If every candidate is cooled down, bypass cooldown rather than failing with 0 attempts.
	failoverCooldowns.mark("deepseek", "key-cd", "deepseek-reasoner", llm.FailureModelOrLimit, nil)
	calls = nil
	_, err = Execute(context.Background(), Request{
		Provider: "deepseek",
		APIKey:   "key-cd",
		Model:    "deepseek-chat",
		Prompt:   `Audit. Return {"findings":[]}`,
	})
	if err != nil || len(calls) == 0 {
		t.Fatalf("expected cooldown bypass when all candidates are cooled, got calls=%v err=%v", calls, err)
	}
}

func TestProviderPresetsModelsAndStaticAuditEndpoints(t *testing.T) {
	server := New(nil)

	presetsReq := httptest.NewRequest(http.MethodGet, "/api/providers/presets", nil)
	presetsRec := httptest.NewRecorder()
	server.ServeHTTP(presetsRec, presetsReq)
	if presetsRec.Code != http.StatusOK || !strings.Contains(presetsRec.Body.String(), `"claude"`) || !strings.Contains(presetsRec.Body.String(), `"deepseek-reasoner"`) {
		t.Fatalf("unexpected /api/providers/presets response: %d %s", presetsRec.Code, presetsRec.Body.String())
	}

	modelsServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") == "Bearer bad-secret-xyz" {
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte(`{"error":{"message":"invalid api key bad-secret-xyz"}}`))
			return
		}
		_, _ = w.Write([]byte(`{"data":[{"id":"gpt-custom-1"},{"id":"gpt-5"},{"id":"text-embedding-3-large"}]}`))
	}))
	defer modelsServer.Close()
	t.Setenv("GOOSEYARD_OPENAI_BASE_URL", modelsServer.URL+"/v1")

	badReq := httptest.NewRequest(http.MethodPost, "/api/providers/models", strings.NewReader(`{"provider":"openai","api_key":"bad-secret-xyz"}`))
	badRec := httptest.NewRecorder()
	server.ServeHTTP(badRec, badReq)
	if badRec.Code != http.StatusUnauthorized || strings.Contains(badRec.Body.String(), "bad-secret-xyz") {
		t.Fatalf("expected redacted 401 on invalid key, got %d %s", badRec.Code, badRec.Body.String())
	}

	okReq := httptest.NewRequest(http.MethodPost, "/api/providers/models", strings.NewReader(`{"provider":"openai","api_key":"good-key"}`))
	okRec := httptest.NewRecorder()
	server.ServeHTTP(okRec, okReq)
	if okRec.Code != http.StatusOK {
		t.Fatalf("expected 200 for live model fetch, got %d %s", okRec.Code, okRec.Body.String())
	}
	var modelsResp struct {
		OK     bool     `json:"ok"`
		Models []string `json:"models"`
	}
	if err := json.Unmarshal(okRec.Body.Bytes(), &modelsResp); err != nil || !modelsResp.OK {
		t.Fatalf("decode models resp failed: %v %s", err, okRec.Body.String())
	}
	if len(modelsResp.Models) != 2 || modelsResp.Models[0] != "gpt-5" || modelsResp.Models[1] != "gpt-custom-1" {
		t.Fatalf("expected ranked live chat models filtering embeddings, got %v", modelsResp.Models)
	}

	auditReq := httptest.NewRequest(http.MethodPost, "/api/contracts/static-audit", strings.NewReader(`{"path":"dao.gno","source":"package dao\nfunc Ping() {}"}`))
	auditRec := httptest.NewRecorder()
	server.ServeHTTP(auditRec, auditReq)
	if auditRec.Code != http.StatusOK || !strings.Contains(auditRec.Body.String(), `"findings":`) {
		t.Fatalf("unexpected static audit response: %d %s", auditRec.Code, auditRec.Body.String())
	}
}

func TestMCPPoolDiscoveryCacheAndTransportDetection(t *testing.T) {
	pool := newMCPClientPool()
	pool.setCached("k1", "cached-payload", time.Minute)
	if got, ok := pool.getCached("k1"); !ok || got != "cached-payload" {
		t.Fatalf("expected cache hit, got %q %v", got, ok)
	}
	pool.setCached("k2", "expired", -time.Second)
	if _, ok := pool.getCached("k2"); ok {
		t.Fatalf("expected expired cache entry miss")
	}
	if !isMCPTransportError(errors.New("write: broken pipe")) || isMCPTransportError(errors.New("tool invalid arguments")) {
		t.Fatalf("unexpected transport error classification")
	}
}

func TestNativeStaticAuditFlagsVulnerabilitiesWithQuickFixAndScore(t *testing.T) {
	server := New(nil)
	src := `package vault

import "std"

var total int64

func Increment(amount int64) {
	total += amount
}

func Read() int64 {
	return total
}
`
	body := `{"path":"vault/vault.gno","source":` + func() string { b, _ := json.Marshal(src); return string(b) }() + `}`
	req := httptest.NewRequest(http.MethodPost, "/api/contracts/static-audit", strings.NewReader(body))
	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", rec.Code, rec.Body.String())
	}
	var resp struct {
		OK       bool                 `json:"ok"`
		Summary  StaticAuditSummary   `json:"summary"`
		Findings []StaticAuditFinding `json:"findings"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if !resp.OK || resp.Summary.FunctionsAnalyzed != 2 || resp.Summary.MutatingEntrypoints != 1 {
		t.Fatalf("unexpected audit summary: %+v", resp.Summary)
	}
	if resp.Summary.Score >= 100 || resp.Summary.Grade == "A" {
		t.Fatalf("expected degraded security score on vulnerable contract, got %+v", resp.Summary)
	}
	var sawAccess, sawStd, sawAmount bool
	for _, f := range resp.Findings {
		switch f.Rule {
		case "missing-access-control":
			sawAccess = true
			if f.Line <= 0 || f.Function != "Increment" || !strings.Contains(f.QuickFixCode, "runtime.OriginCaller()") {
				t.Fatalf("expected line, function, and quick-fix snippet on access control finding, got %+v", f)
			}
		case "legacy-std-import":
			sawStd = true
		case "unchecked-amount":
			sawAmount = true
			if !strings.Contains(f.QuickFixCode, "if amount <= 0") {
				t.Fatalf("expected deterministic quick-fix snippet on unchecked-amount finding, got %+v", f)
			}
		}
	}
	if !sawAccess || !sawStd || !sawAmount {
		t.Fatalf("expected missing-access-control, legacy-std-import, and unchecked-amount; got %+v", resp.Findings)
	}
}

func TestStreamingDoneSwitchMetadataChatTimeoutAndFastModePropagation(t *testing.T) {
	t.Setenv("GOOSEYARD_AUTO_TEST", "0")

	server := New(nil)
	server.StreamHandler = func(ctx context.Context, req Request, onChunk func(StreamChunk) error) (Response, error) {
		msg := `{"summary":"ok","operations":[{"op":"create","path":"dao/dao.gno","content":"package dao\nfunc Ping() string { return \"ok\" }","reason":"realm"}]}`
		_ = onChunk(StreamChunk{Text: msg, Index: 1})
		return Response{
			Message:          msg,
			SwitchedProvider: "deepseek",
			SwitchedModel:    "deepseek-chat",
			SwitchNotice:     "Switched from openai to deepseek (deepseek-chat).",
		}, nil
	}

	req := httptest.NewRequest(http.MethodPost, "/api/contracts/generate?stream=1", strings.NewReader(`{"provider":"openai","api_key":"sk-test","prompt":"write dao","auto_test":false}`))
	req.Header.Set("Accept", "text/event-stream")
	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 SSE stream, got %d: %s", rec.Code, rec.Body.String())
	}
	body := rec.Body.String()
	if !strings.Contains(body, `"switched_provider":"deepseek"`) || !strings.Contains(body, `"switched_model":"deepseek-chat"`) || !strings.Contains(body, `"switch_notice":"Switched from openai to deepseek (deepseek-chat)."`) {
		t.Fatalf("expected switch metadata in SSE done event, got:\n%s", body)
	}

	timeoutServer := New(nil)
	timeoutServer.Handler = func(ctx context.Context, req Request) (Response, error) {
		return Response{}, context.DeadlineExceeded
	}
	chatReq := httptest.NewRequest(http.MethodPost, "/api/chat", strings.NewReader(`{"provider":"openai","api_key":"sk-test","prompt":"audit"}`))
	chatRec := httptest.NewRecorder()
	timeoutServer.ServeHTTP(chatRec, chatReq)
	if chatRec.Code != http.StatusGatewayTimeout {
		t.Fatalf("expected 504 Gateway Timeout on DeadlineExceeded in /api/chat, got %d: %s", chatRec.Code, chatRec.Body.String())
	}

	oa, err := ResolveProvider(llm.ProviderConfig{Name: "openai", APIKey: "sk-test"})
	if err != nil {
		t.Fatal(err)
	}
	fastOA := withFastMode(oa, true)
	if typed, ok := fastOA.(interface{ StreamText(context.Context, string, func(string) error) (string, error) }); !ok || typed == nil {
		t.Fatalf("expected streaming provider preserved after withFastMode")
	}
}
