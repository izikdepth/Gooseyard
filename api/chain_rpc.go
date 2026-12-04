package api

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

// chainRPCConfig is the only place that chooses public Gno RPC endpoints.
var chainRPCConfig = map[string]string{
	"onyx-1":    "https://rpc.onyx.testnets.gno.land:443",
	"gnoland-1": "https://rpc.gno.land:443",
}

const chainRPCTimeout = 5 * time.Second

type jsonRPCResponse struct {
	JSONRPC string `json:"jsonrpc"`
	ID      any    `json:"id"`
	Result  any    `json:"result,omitempty"`
	Error   *struct {
		Code    int    `json:"code"`
		Message string `json:"message"`
		Data    any    `json:"data,omitempty"`
	} `json:"error,omitempty"`
}

func chainRPCBase(network string) (string, bool) {
	base, ok := chainRPCConfig[strings.TrimSpace(network)]
	return strings.TrimRight(base, "/"), ok
}

func (s *Server) callChainRPC(r *http.Request, network, method string, params any) (any, error) {
	base, ok := chainRPCBase(network)
	if !ok {
		return nil, fmt.Errorf("unknown network")
	}

	body, err := json.Marshal(map[string]any{
		"jsonrpc": "2.0",
		"id":      "gooseyard",
		"method":  method,
		"params":  params,
	})
	if err != nil {
		return nil, err
	}

	client := s.RPCHTTPClient
	if client == nil {
		client = &http.Client{Timeout: chainRPCTimeout}
	}

	ctx, cancel := context.WithTimeout(r.Context(), chainRPCTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, base+"/", bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")

	response, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()

	payload, err := io.ReadAll(io.LimitReader(response.Body, 4<<20))
	if err != nil {
		return nil, err
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return nil, fmt.Errorf("RPC returned HTTP %d", response.StatusCode)
	}

	var rpcResponse jsonRPCResponse
	if err := json.Unmarshal(payload, &rpcResponse); err != nil {
		return nil, err
	}
	if rpcResponse.Error != nil {
		return nil, fmt.Errorf("%s", rpcResponse.Error.Message)
	}
	return rpcResponse.Result, nil
}

func (s *Server) validateChainRequest(w http.ResponseWriter, r *http.Request) (string, bool) {
	if r.Method != http.MethodGet && r.Method != http.MethodOptions {
		s.writeStructuredError(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "Use GET.")
		return "", false
	}
	if !s.setCORSHeaders(w, r) {
		return "", false
	}
	if r.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return "", false
	}
	network := strings.TrimSpace(r.URL.Query().Get("network"))
	if _, ok := chainRPCBase(network); !ok {
		s.writeStructuredError(w, http.StatusBadRequest, "UNKNOWN_NETWORK", "Network must be onyx-1 or gnoland-1.")
		return "", false
	}
	return network, true
}

func (s *Server) handleChainStatus(w http.ResponseWriter, r *http.Request) {
	network, ok := s.validateChainRequest(w, r)
	if !ok {
		return
	}
	result, err := s.callChainRPC(r, network, "status", map[string]any{})
	if err != nil {
		s.writeStructuredError(w, http.StatusBadGateway, "RPC_UNAVAILABLE", "The network RPC is unavailable.")
		return
	}
	s.writeJSON(w, http.StatusOK, map[string]any{"network": network, "status": result})
}

func (s *Server) handleChainTx(w http.ResponseWriter, r *http.Request) {
	network, ok := s.validateChainRequest(w, r)
	if !ok {
		return
	}
	hash := strings.Trim(strings.TrimPrefix(r.URL.Path, "/chain/tx/"), "/")
	if hash == "" {
		s.writeStructuredError(w, http.StatusBadRequest, "TX_HASH_REQUIRED", "A transaction hash is required.")
		return
	}
	result, err := s.callChainRPC(r, network, "tx", map[string]any{"hash": hash})
	if err != nil {
		if strings.Contains(strings.ToLower(err.Error()), "could not find tx result") {
			s.writeJSON(w, http.StatusOK, map[string]any{"network": network, "hash": hash, "status": "pending"})
			return
		}
		s.writeStructuredError(w, http.StatusBadGateway, "RPC_UNAVAILABLE", "The network RPC is unavailable.")
		return
	}
	s.writeJSON(w, http.StatusOK, map[string]any{"network": network, "hash": hash, "status": "confirmed", "transaction": result})
}

func (s *Server) handleChainBalance(w http.ResponseWriter, r *http.Request) {
	network, ok := s.validateChainRequest(w, r)
	if !ok {
		return
	}
	address := strings.Trim(strings.TrimPrefix(r.URL.Path, "/chain/balance/"), "/")
	if len(address) < 3 || !strings.HasPrefix(address, "g1") {
		s.writeStructuredError(w, http.StatusBadRequest, "INVALID_ADDRESS", "A Gno g1 address is required.")
		return
	}
	result, err := s.callChainRPC(r, network, "abci_query", map[string]any{"path": "bank/balances/" + address})
	if err != nil {
		s.writeStructuredError(w, http.StatusBadGateway, "RPC_UNAVAILABLE", "The network RPC is unavailable.")
		return
	}
	s.writeJSON(w, http.StatusOK, map[string]any{"network": network, "address": address, "balance": result})
}

func (s *Server) writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	setNoStoreHeaders(w)
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func (s *Server) writeStructuredError(w http.ResponseWriter, status int, code, message string) {
	s.writeJSON(w, status, map[string]any{"error": map[string]any{"code": code, "message": message}})
}
