package api

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"Gooseyard/gno"
)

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

// GnoExecutionRequest describes a source package to build, test, or preview.
type GnoExecutionRequest struct {
	Name   string            `json:"name"`
	Source string            `json:"source"`
	Files  []gno.ProjectFile `json:"files"`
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
		req.Name = "gooseyard-contract"
	}
	if strings.TrimSpace(req.Source) == "" && len(req.Files) == 0 {
		http.Error(w, "source or files are required", http.StatusBadRequest)
		return GnoExecutionRequest{}, false
	}
	return req, true
}

func writeGnoResult(w http.ResponseWriter, result gno.Result) {
	w.Header().Set("Content-Type", "application/json")
	if result.Status == "unavailable" {
		w.WriteHeader(http.StatusServiceUnavailable)
	} else {
		// Return 200 OK for both passed and failed execution results so clients
		// always receive the structured command, output, and error log.
		w.WriteHeader(http.StatusOK)
	}
	_ = json.NewEncoder(w).Encode(result)
}

func (s *Server) runSandboxedEndpoint(w http.ResponseWriter, r *http.Request, run func(GnoExecutionRequest) gno.Result) {
	req, ok := s.decodeGnoExecution(w, r)
	if !ok {
		return
	}
	releaseSlot, allowed := s.acquireHeavyRequestSlot(r)
	if !allowed {
		w.Header().Set("Retry-After", "5")
		s.writeStructuredError(w, http.StatusTooManyRequests, "too_many_concurrent_requests", "Too many sandbox tests running at once from this client.")
		return
	}
	defer releaseSlot()
	writeGnoResult(w, run(req))
}

func (s *Server) handleGnoBuild(w http.ResponseWriter, r *http.Request) {
	s.runSandboxedEndpoint(w, r, func(req GnoExecutionRequest) gno.Result {
		if len(req.Files) > 0 {
			return gno.BuildFiles(r.Context(), req.Name, req.Files)
		}
		return gno.Build(r.Context(), req.Name, req.Source)
	})
}

func (s *Server) handleGnoTest(w http.ResponseWriter, r *http.Request) {
	s.runSandboxedEndpoint(w, r, func(req GnoExecutionRequest) gno.Result {
		if len(req.Files) > 0 {
			return gno.TestFiles(r.Context(), req.Name, req.Files)
		}
		return gno.Test(r.Context(), req.Name, req.Source)
	})
}

func (s *Server) handleGnoPreview(w http.ResponseWriter, r *http.Request) {
	s.runSandboxedEndpoint(w, r, func(req GnoExecutionRequest) gno.Result {
		return gno.Preview(r.Context(), req.Name, req.Source)
	})
}
