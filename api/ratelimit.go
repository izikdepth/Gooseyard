package api

import (
	"net"
	"net/http"
	"os"
	"strings"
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
	ip := s.clientIP(r)

	s.apiLimitMu.Lock()
	defer s.apiLimitMu.Unlock()
	if s.apiHits == nil {
		s.apiHits = make(map[string][]time.Time)
	}
	if _, exists := s.apiHits[ip]; !exists && len(s.apiHits) >= maxRateLimitEntries {
		for existing := range s.apiHits {
			delete(s.apiHits, existing)
			break
		}
	}
	cutoff := time.Now().Add(-time.Duration(windowSeconds) * time.Second)
	hits := s.apiHits[ip][:0]
	for _, hit := range s.apiHits[ip] {
		if hit.After(cutoff) {
			hits = append(hits, hit)
		}
	}
	if len(hits) >= limit {
		s.apiHits[ip] = hits
		return false
	}
	s.apiHits[ip] = append(hits, time.Now())
	return true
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
