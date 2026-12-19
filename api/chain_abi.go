package api

import (
	"encoding/base64"
	"encoding/json"
	"net/http"
	"regexp"
	"strings"
)

var realmPathRE = regexp.MustCompile(`^gno\.land/[rp]/[a-zA-Z0-9_./-]{1,200}$`)

const maxEvalExprLen = 2048

// queryVM runs a read-only vm/* ABCI query and returns the decoded response data.
func (s *Server) queryVM(r *http.Request, network, path, data string) (string, error) {
	params := map[string]any{
		"path": path,
		"data": base64.StdEncoding.EncodeToString([]byte(data)),
	}
	result, err := s.callChainRPC(r, network, "abci_query", params)
	if err != nil {
		return "", err
	}
	raw, err := json.Marshal(result)
	if err != nil {
		return "", err
	}
	var parsed struct {
		Response struct {
			ResponseBase struct {
				Error any    `json:"Error"`
				Data  string `json:"Data"`
				Log   string `json:"Log"`
			} `json:"ResponseBase"`
		} `json:"response"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return "", err
	}
	base := parsed.Response.ResponseBase
	if base.Error != nil {
		msg := strings.TrimSpace(base.Log)
		if msg == "" {
			msg = "query failed"
		}
		return "", &vmQueryError{msg}
	}
	decoded, err := base64.StdEncoding.DecodeString(base.Data)
	if err != nil {
		return base.Data, nil
	}
	return string(decoded), nil
}

type vmQueryError struct{ msg string }

func (e *vmQueryError) Error() string { return e.msg }

func (s *Server) writeVMError(w http.ResponseWriter, err error) {
	if qe, ok := err.(*vmQueryError); ok {
		s.writeStructuredError(w, http.StatusUnprocessableEntity, "VM_QUERY_FAILED", qe.msg)
		return
	}
	s.writeStructuredError(w, http.StatusBadGateway, "RPC_UNAVAILABLE", "The network RPC is unavailable.")
}

// handleChainABI returns the live exported function signatures of a realm/package.
func (s *Server) handleChainABI(w http.ResponseWriter, r *http.Request) {
	network, ok := s.validateChainRequest(w, r)
	if !ok {
		return
	}
	pkg := strings.TrimSpace(r.URL.Query().Get("pkgpath"))
	if !realmPathRE.MatchString(pkg) || strings.Contains(pkg, "..") {
		s.writeStructuredError(w, http.StatusBadRequest, "INVALID_PACKAGE_PATH", "A package path like gno.land/r/<namespace>/<realm> is required.")
		return
	}
	data, err := s.queryVM(r, network, "vm/qfuncs", pkg)
	if err != nil {
		s.writeVMError(w, err)
		return
	}
	var funcs []json.RawMessage
	if err := json.Unmarshal([]byte(data), &funcs); err != nil {
		s.writeStructuredError(w, http.StatusBadGateway, "ABI_DECODE_FAILED", "The realm returned an unreadable ABI.")
		return
	}
	s.writeJSON(w, http.StatusOK, map[string]any{"network": network, "pkgpath": pkg, "functions": funcs})
}

// handleChainEval runs a read-only vm/qeval expression (no transaction, no gas).
func (s *Server) handleChainEval(w http.ResponseWriter, r *http.Request) {
	network, ok := s.validateChainRequest(w, r)
	if !ok {
		return
	}
	pkg := strings.TrimSpace(r.URL.Query().Get("pkgpath"))
	expr := strings.TrimSpace(r.URL.Query().Get("expr"))
	if !realmPathRE.MatchString(pkg) || strings.Contains(pkg, "..") {
		s.writeStructuredError(w, http.StatusBadRequest, "INVALID_PACKAGE_PATH", "A package path like gno.land/r/<namespace>/<realm> is required.")
		return
	}
	if expr == "" || len(expr) > maxEvalExprLen {
		s.writeStructuredError(w, http.StatusBadRequest, "INVALID_EXPRESSION", "A call expression is required.")
		return
	}
	data, err := s.queryVM(r, network, "vm/qeval", pkg+"."+expr)
	if err != nil {
		s.writeVMError(w, err)
		return
	}
	s.writeJSON(w, http.StatusOK, map[string]any{"network": network, "pkgpath": pkg, "expr": expr, "result": data})
}
