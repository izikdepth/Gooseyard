package main

import "testing"

func TestNormalizeListenAddr(t *testing.T) {
	cases := []struct {
		in   string
		want string
	}{
		{"", ":8080"},
		{"8080", ":8080"},
		{"3000", ":3000"},
		{":8080", ":8080"},
		{"0.0.0.0:9090", "0.0.0.0:9090"},
	}
	for _, tc := range cases {
		if got := normalizeListenAddr(tc.in); got != tc.want {
			t.Fatalf("normalizeListenAddr(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}
