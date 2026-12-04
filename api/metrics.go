package api

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const (
	metricsRetentionDays = 45
	maxStoredTotalUsers  = 250_000
	maxStoredDeployTxs   = 50_000
)

// MetricsSummary is the public telemetry snapshot returned by GET /api/metrics.
type MetricsSummary struct {
	ContractsDeployed          int64            `json:"contracts_deployed"`
	ContractsDeployedByNetwork map[string]int64 `json:"contracts_deployed_by_network"`
	ContractsGenerated         int64            `json:"contracts_generated"`
	DailyActiveUsers           int              `json:"daily_active_users"`
	WeeklyActiveUsers          int              `json:"weekly_active_users"`
	MonthlyActiveUsers         int              `json:"monthly_active_users"`
	TotalUsers                 int              `json:"total_users"`
	UpdatedAt                  string           `json:"updated_at"`
}

type metricsDiskState struct {
	ContractsDeployed          int64                       `json:"contracts_deployed"`
	ContractsDeployedByNetwork map[string]int64            `json:"contracts_deployed_by_network"`
	ContractsGenerated         int64                       `json:"contracts_generated"`
	TotalUsers                 map[string]int64            `json:"total_users"`
	DailyBuckets               map[string]map[string]bool  `json:"daily_buckets"`
	DeployedTxHashes           map[string]int64            `json:"deployed_tx_hashes"`
}

// MetricsStore tracks unique users (DAU/WAU/MAU/total) and deployed/generated contracts
// with optional atomic JSON persistence across server restarts.
type MetricsStore struct {
	mu    sync.Mutex
	path  string
	nowFn func() time.Time
	state metricsDiskState
}

// DefaultMetricsPath returns the standard per-user metrics file location unless
// GOOSEYARD_METRICS_PATH overrides it.
func DefaultMetricsPath() string {
	if configured := strings.TrimSpace(os.Getenv("GOOSEYARD_METRICS_PATH")); configured != "" {
		return configured
	}
	if xdg := strings.TrimSpace(os.Getenv("XDG_DATA_HOME")); xdg != "" {
		return filepath.Join(xdg, "gooseyard", "metrics.json")
	}
	if home, err := os.UserHomeDir(); err == nil && home != "" {
		return filepath.Join(home, ".local", "share", "gooseyard", "metrics.json")
	}
	return filepath.Join(os.TempDir(), "gooseyard-metrics.json")
}

// NewMetricsStore creates a thread-safe analytics store. Passing path="" keeps
// metrics purely in-memory (ideal for isolated unit tests).
func NewMetricsStore(path string) *MetricsStore {
	store := &MetricsStore{
		path:  strings.TrimSpace(path),
		nowFn: func() time.Time { return time.Now().UTC() },
		state: metricsDiskState{
			ContractsDeployedByNetwork: map[string]int64{"onyx-1": 0, "gnoland-1": 0},
			TotalUsers:                 make(map[string]int64),
			DailyBuckets:               make(map[string]map[string]bool),
			DeployedTxHashes:           make(map[string]int64),
		},
	}
	if store.path != "" {
		store.loadLocked()
	}
	return store
}

func hashMetricIdentity(raw string) string {
	sum := sha256.Sum256([]byte(strings.TrimSpace(raw)))
	return hex.EncodeToString(sum[:16])
}

// RecordUser marks a client identity active on the current UTC date.
func (m *MetricsStore) RecordUser(rawIdentity string) {
	if m == nil {
		return
	}
	rawIdentity = strings.TrimSpace(rawIdentity)
	if rawIdentity == "" {
		return
	}
	id := hashMetricIdentity(rawIdentity)

	m.mu.Lock()
	defer m.mu.Unlock()
	now := m.nowFn().UTC()
	dayKey := now.Format("2006-01-02")

	bucket := m.state.DailyBuckets[dayKey]
	alreadyToday := bucket != nil && bucket[id]
	_, knownEver := m.state.TotalUsers[id]
	if alreadyToday && knownEver {
		return
	}

	if bucket == nil {
		bucket = make(map[string]bool)
		m.state.DailyBuckets[dayKey] = bucket
	}
	bucket[id] = true
	if len(m.state.TotalUsers) >= maxStoredTotalUsers && !knownEver {
		// Evict oldest single user entry to keep storage bounded.
		var oldestKey string
		var oldestTs int64
		for k, ts := range m.state.TotalUsers {
			if oldestKey == "" || ts < oldestTs {
				oldestKey = k
				oldestTs = ts
			}
		}
		if oldestKey != "" {
			delete(m.state.TotalUsers, oldestKey)
		}
	}
	m.state.TotalUsers[id] = now.Unix()
	m.pruneBucketsLocked(now)
	m.saveLocked()
}

// RecordDeploy increments deployed-contract totals (deduplicating by txHash when supplied).
func (m *MetricsStore) RecordDeploy(network, txHash string) bool {
	if m == nil {
		return false
	}
	normNet := normalizeNetwork(network)
	if !isSupportedNetwork(normNet) {
		normNet = DefaultGnoNetwork
	}
	txHash = strings.TrimSpace(txHash)

	m.mu.Lock()
	defer m.mu.Unlock()
	now := m.nowFn().UTC()
	if txHash != "" {
		if _, exists := m.state.DeployedTxHashes[txHash]; exists {
			return false
		}
		if len(m.state.DeployedTxHashes) >= maxStoredDeployTxs {
			for k := range m.state.DeployedTxHashes {
				delete(m.state.DeployedTxHashes, k)
				break
			}
		}
		m.state.DeployedTxHashes[txHash] = now.Unix()
	}
	if m.state.ContractsDeployedByNetwork == nil {
		m.state.ContractsDeployedByNetwork = map[string]int64{}
	}
	m.state.ContractsDeployed++
	m.state.ContractsDeployedByNetwork[normNet]++
	m.saveLocked()
	return true
}

// RecordGeneration increments generated contract completions.
func (m *MetricsStore) RecordGeneration() {
	if m == nil {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.state.ContractsGenerated++
	m.saveLocked()
}

// Summary computes DAU, trailing-7-day WAU, trailing-30-day MAU, total users, and deploy totals.
func (m *MetricsStore) Summary() MetricsSummary {
	if m == nil {
		return MetricsSummary{
			ContractsDeployedByNetwork: map[string]int64{"onyx-1": 0, "gnoland-1": 0},
			UpdatedAt:                  time.Now().UTC().Format(time.RFC3339),
		}
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	now := m.nowFn().UTC()

	dayKey := now.Format("2006-01-02")
	dau := len(m.state.DailyBuckets[dayKey])

	weeklySet := make(map[string]struct{})
	for i := 0; i < 7; i++ {
		k := now.AddDate(0, 0, -i).Format("2006-01-02")
		for uid := range m.state.DailyBuckets[k] {
			weeklySet[uid] = struct{}{}
		}
	}
	monthlySet := make(map[string]struct{})
	for i := 0; i < 30; i++ {
		k := now.AddDate(0, 0, -i).Format("2006-01-02")
		for uid := range m.state.DailyBuckets[k] {
			monthlySet[uid] = struct{}{}
		}
	}

	byNet := make(map[string]int64, len(m.state.ContractsDeployedByNetwork)+2)
	byNet["onyx-1"] = m.state.ContractsDeployedByNetwork["onyx-1"]
	byNet["gnoland-1"] = m.state.ContractsDeployedByNetwork["gnoland-1"]
	for k, v := range m.state.ContractsDeployedByNetwork {
		byNet[k] = v
	}

	return MetricsSummary{
		ContractsDeployed:          m.state.ContractsDeployed,
		ContractsDeployedByNetwork: byNet,
		ContractsGenerated:         m.state.ContractsGenerated,
		DailyActiveUsers:           dau,
		WeeklyActiveUsers:          len(weeklySet),
		MonthlyActiveUsers:         len(monthlySet),
		TotalUsers:                 len(m.state.TotalUsers),
		UpdatedAt:                  now.Format(time.RFC3339),
	}
}

func (m *MetricsStore) pruneBucketsLocked(now time.Time) {
	cutoff := now.AddDate(0, 0, -metricsRetentionDays).Format("2006-01-02")
	for dayKey := range m.state.DailyBuckets {
		if dayKey < cutoff {
			delete(m.state.DailyBuckets, dayKey)
		}
	}
}

func (m *MetricsStore) loadLocked() {
	data, err := os.ReadFile(m.path)
	if err != nil {
		return
	}
	var disk metricsDiskState
	if err := json.Unmarshal(data, &disk); err != nil {
		return
	}
	if disk.ContractsDeployedByNetwork == nil {
		disk.ContractsDeployedByNetwork = map[string]int64{"onyx-1": 0, "gnoland-1": 0}
	}
	if disk.TotalUsers == nil {
		disk.TotalUsers = make(map[string]int64)
	}
	if disk.DailyBuckets == nil {
		disk.DailyBuckets = make(map[string]map[string]bool)
	}
	if disk.DeployedTxHashes == nil {
		disk.DeployedTxHashes = make(map[string]int64)
	}
	m.state = disk
}

func (m *MetricsStore) saveLocked() {
	if m.path == "" {
		return
	}
	if err := os.MkdirAll(filepath.Dir(m.path), 0o750); err != nil {
		return
	}
	encoded, err := json.Marshal(m.state)
	if err != nil {
		return
	}
	tmpPath := m.path + ".tmp"
	if err := os.WriteFile(tmpPath, encoded, 0o600); err != nil {
		return
	}
	_ = os.Rename(tmpPath, m.path)
}

func (s *Server) metricsStore() *MetricsStore {
	if s.Metrics != nil {
		return s.Metrics
	}
	s.metricsOnce.Do(func() {
		if configured := strings.TrimSpace(os.Getenv("GOOSEYARD_METRICS_PATH")); configured != "" {
			s.defaultMetrics = NewMetricsStore(configured)
		} else {
			s.defaultMetrics = NewMetricsStore("")
		}
	})
	return s.defaultMetrics
}

func (s *Server) metricIdentityForRequest(r *http.Request, explicitID string) string {
	if trimmed := strings.TrimSpace(explicitID); trimmed != "" {
		return "id:" + trimmed
	}
	if hdr := strings.TrimSpace(r.Header.Get("X-Gooseyard-Client")); hdr != "" {
		return "client:" + hdr
	}
	return "ip:" + s.clientIP(r) + "|" + strings.TrimSpace(r.UserAgent())
}

func (s *Server) recordActiveUserFromRequest(r *http.Request, explicitID string) {
	if r == nil {
		return
	}
	s.metricsStore().RecordUser(s.metricIdentityForRequest(r, explicitID))
}

func (s *Server) handleMetrics(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "public, max-age=10")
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
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", "GET, OPTIONS")
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	_ = json.NewEncoder(w).Encode(s.metricsStore().Summary())
}

func (s *Server) handleMetricsVisit(w http.ResponseWriter, r *http.Request) {
	setNoStoreHeaders(w)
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
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", "POST, OPTIONS")
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var payload struct {
		ClientID string `json:"client_id"`
	}
	_ = decodeJSONBody(w, r, &payload)
	s.recordActiveUserFromRequest(r, payload.ClientID)
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	_ = json.NewEncoder(w).Encode(s.metricsStore().Summary())
}

func (s *Server) handleMetricsDeploy(w http.ResponseWriter, r *http.Request) {
	setNoStoreHeaders(w)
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
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", "POST, OPTIONS")
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var payload struct {
		Network     string `json:"network"`
		PackagePath string `json:"package_path"`
		TxHash      string `json:"tx_hash"`
		Creator     string `json:"creator"`
		ClientID    string `json:"client_id"`
	}
	if err := decodeJSONBody(w, r, &payload); err != nil {
		s.writeStructuredError(w, http.StatusBadRequest, "invalid_request", "invalid JSON deploy metric payload")
		return
	}
	if strings.TrimSpace(payload.Network) != "" {
		norm := normalizeNetwork(payload.Network)
		if !isSupportedNetwork(norm) {
			s.writeStructuredError(w, http.StatusBadRequest, "invalid_request", "unsupported Gno network")
			return
		}
		payload.Network = norm
	} else {
		payload.Network = DefaultGnoNetwork
	}
	id := payload.ClientID
	if id == "" && strings.HasPrefix(strings.TrimSpace(payload.Creator), "g1") {
		id = "wallet:" + strings.TrimSpace(payload.Creator)
	}
	s.recordActiveUserFromRequest(r, id)
	recorded := s.metricsStore().RecordDeploy(payload.Network, payload.TxHash)
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	_ = json.NewEncoder(w).Encode(map[string]any{
		"recorded": recorded,
		"metrics":  s.metricsStore().Summary(),
	})
}
