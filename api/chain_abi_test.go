package api

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestChainABIRejectsBadInput(t *testing.T) {
	s := &Server{}
	for _, path := range []string{
		"/chain/abi?network=onyx-1&pkgpath=evil",
		"/chain/abi?network=onyx-1&pkgpath=gno.land/r/../x",
		"/chain/abi?network=nope&pkgpath=gno.land/r/a/b",
		"/chain/eval?network=onyx-1&pkgpath=gno.land/r/a/b&expr=",
	} {
		w := httptest.NewRecorder()
		s.handleChainABI(w, httptest.NewRequest(http.MethodGet, path, nil))
		if path[:11] == "/chain/eval" {
			w = httptest.NewRecorder()
			s.handleChainEval(w, httptest.NewRequest(http.MethodGet, path, nil))
		}
		if w.Code != http.StatusBadRequest {
			t.Errorf("%s: got %d", path, w.Code)
		}
	}
}
