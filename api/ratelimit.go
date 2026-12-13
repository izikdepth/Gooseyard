package api

import (
	"net"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"
)

const (
	defaultAPIRateLimit               = 120
	defaultAPIWindowSeconds           = 60
	defaultMaxConcurrentStreamsPerIP  = 3
	defaultMaxGlobalConcurrentStreams = 64
)

func (s *Server) clientIP(r *http.Request) string {
	if r == nil {
		return "unknown"
	}
	if os.Getenv("TRUST_PROXY") == "1" {
		if forwarded := r.Header.Get("X-Forwarded-For"); forwarded != "" {
			parts := strings.Split(forwarded, ",")
			for i := len(parts) - 1; i >= 0; i-- {
				if candidate := strings.TrimSpace(parts[i]); candidate != "" {
					return candidate
				}
			}
		}
	}
	host, _, err := net.SplitHostPort(strings.TrimSpace(r.RemoteAddr))
	if err == nil && host != "" {
		return host
	}
	if strings.TrimSpace(r.RemoteAddr) != "" {
		return strings.TrimSpace(r.RemoteAddr)
	}
	return "unknown"
}

// allowWindowedHit applies a sliding-window per-key cap and evicts expired keys before
// bounding total entries at maxRateLimitEntries.
func allowWindowedHit(mu *sync.Mutex, buckets *map[string][]time.Time, key string, limit, windowSeconds int) bool {
	now := time.Now()
	cutoff := now.Add(-time.Duration(windowSeconds) * time.Second)

	mu.Lock()
	defer mu.Unlock()
	if *buckets == nil {
		*buckets = make(map[string][]time.Time)
	}
	store := *buckets
	if _, exists := store[key]; !exists && len(store) >= maxRateLimitEntries {
		for existing, times := range store {
			if len(times) == 0 || !times[len(times)-1].After(cutoff) {
				delete(store, existing)
			}
		}
		if len(store) >= maxRateLimitEntries {
			for existing := range store {
				delete(store, existing)
				break
			}
		}
	}
	raw := store[key]
	start := 0
	if len(raw) > 0 && !raw[0].After(cutoff) {
		for start < len(raw) && !raw[start].After(cutoff) {
			start++
		}
		if start > 0 {
			copy(raw, raw[start:])
			raw = raw[:len(raw)-start]
		}
	}
	if len(raw) >= limit {
		store[key] = raw
		return false
	}
	store[key] = append(raw, now)
	return true
}

// allowAPIRequest applies a sliding-window per-IP cap across API routes so opening
// dozens of tabs or polling storms cannot overwhelm the server.
func (s *Server) allowAPIRequest(r *http.Request) bool {
	if r == nil || r.Method == http.MethodOptions {
		return true
	}
	limit := envInt("GOOSEYARD_API_RATE_LIMIT", defaultAPIRateLimit)
	windowSeconds := envInt("GOOSEYARD_API_RATE_WINDOW_SECONDS", defaultAPIWindowSeconds)
	if limit < 1 {
		limit = defaultAPIRateLimit
	}
	if windowSeconds < 1 {
		windowSeconds = defaultAPIWindowSeconds
	}
	return allowWindowedHit(&s.apiLimitMu, &s.apiHits, s.clientIP(r), limit, windowSeconds)
}

// acquireHeavyRequestSlot bounds simultaneous SSE/Gno-heavy requests globally and per IP,
// stopping multi-tab floods from holding unbounded open streams or starving worker slots.
func (s *Server) acquireHeavyRequestSlot(r *http.Request) (func(), bool) {
	perIPCap := envInt("GOOSEYARD_MAX_CONCURRENT_STREAMS_PER_IP", defaultMaxConcurrentStreamsPerIP)
	globalCap := envInt("GOOSEYARD_MAX_GLOBAL_ACTIVE_STREAMS", defaultMaxGlobalConcurrentStreams)
	if perIPCap < 1 {
		perIPCap = defaultMaxConcurrentStreamsPerIP
	}
	if globalCap < 1 {
		globalCap = defaultMaxGlobalConcurrentStreams
	}
	ip := s.clientIP(r)

	s.activeHeavyMu.Lock()
	defer s.activeHeavyMu.Unlock()
	if s.activeHeavyByIP == nil {
		s.activeHeavyByIP = make(map[string]int)
	}
	if s.activeHeavyGlobal >= globalCap || s.activeHeavyByIP[ip] >= perIPCap {
		return nil, false
	}
	s.activeHeavyGlobal++
	s.activeHeavyByIP[ip]++

	released := false
	return func() {
		s.activeHeavyMu.Lock()
		defer s.activeHeavyMu.Unlock()
		if released {
			return
		}
		released = true
		if s.activeHeavyGlobal > 0 {
			s.activeHeavyGlobal--
		}
		if cur := s.activeHeavyByIP[ip]; cur <= 1 {
			delete(s.activeHeavyByIP, ip)
		} else {
			s.activeHeavyByIP[ip] = cur - 1
		}
	}, true
}
