package api

import (
	_ "embed"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

//go:embed catalog_data.json
var embeddedCatalogJSON []byte

// CatalogAsset describes one deployed Cosmic Bull /p/ package or /r/ realm
// along with its chain-specific import paths, AST-extracted signatures,
// dependencies, and full source files.
type CatalogAsset struct {
	ID               string            `json:"id"`
	Name             string            `json:"name"`
	Item             string            `json:"item"`
	Kind             string            `json:"kind"`
	Role             string            `json:"role"`
	Category         string            `json:"category,omitempty"`
	Network          string            `json:"network"`
	ImportPath       string            `json:"import_path"`
	NetworkPaths     map[string]string `json:"network_paths"`
	Purpose          string            `json:"purpose"`
	Summary          string            `json:"summary,omitempty"`
	Doc              string            `json:"doc,omitempty"`
	Limitations      string            `json:"limitations,omitempty"`
	SourceURL        string            `json:"source_url"`
	License          string            `json:"license"`
	GnoMod           string            `json:"gnomod,omitempty"`
	Dependencies     []string          `json:"dependencies"`
	TestDependencies []string          `json:"test_dependencies,omitempty"`
	Signatures       []string          `json:"signatures"`
	Files            map[string]string `json:"files"`
	SHA256           string            `json:"sha256"`
}

type catalogFile struct {
	Version     int               `json:"version"`
	GeneratedAt string            `json:"generated_at"`
	Source      string            `json:"source"`
	Networks    map[string]string `json:"networks"`
	Assets      []CatalogAsset    `json:"assets"`
}

var (
	catalogOnce sync.Once
	catalogData catalogFile
)

func loadCatalogFile() catalogFile {
	catalogOnce.Do(func() {
		if len(embeddedCatalogJSON) == 0 {
			return
		}
		_ = json.Unmarshal(embeddedCatalogJSON, &catalogData)
	})
	return catalogData
}

// LoadCosmicBullCatalog returns all indexed Cosmic Bull assets across onyx-1 and gnoland-1.
func LoadCosmicBullCatalog() []CatalogAsset {
	return loadCatalogFile().Assets
}

var domainSynonyms = map[string][]string{
	"invoice":      {"invoices", "receivables", "aging", "latefees", "duebook", "coinio", "feeledger"},
	"invoices":     {"invoices", "receivables", "aging", "latefees", "coinio", "feeledger"},
	"escrow":       {"deposits", "coinio", "duebook", "feeledger", "crowdfund"},
	"deposit":      {"deposits", "coinio", "feeledger", "duebook"},
	"payment":      {"coinio", "feeledger", "duebook", "deposits", "netting"},
	"payout":       {"coinio", "feeledger", "revshare", "fee_split", "payroll"},
	"split":        {"fee_split", "revshare", "feeledger", "coinio"},
	"fee":          {"feeledger", "fee_split", "latefees", "coinio"},
	"fees":         {"feeledger", "fee_split", "latefees", "coinio"},
	"subscription": {"subscriptions", "upkeep", "coinio", "feeledger"},
	"recurring":    {"subscriptions", "upkeep", "periods", "duebook"},
	"permission":   {"permbook", "permission_registry"},
	"permissions":  {"permbook", "permission_registry"},
	"rbac":         {"permbook", "permission_registry"},
	"role":         {"permbook", "permission_registry"},
	"auth":         {"permbook", "permission_registry"},
	"budget":       {"budgets", "spendbook", "coinio", "feeledger"},
	"allowance":    {"spendbook", "budgets"},
	"spend":        {"spendbook", "budgets", "reimbursements"},
	"crowdfund":    {"crowdfund", "duebook", "coinio", "feeledger"},
	"fundraise":    {"crowdfund", "duebook", "coinio", "feeledger"},
	"auction":      {"auction", "sealedbid", "coinio", "feeledger"},
	"bid":          {"auction", "sealedbid", "coinio"},
	"vesting":      {"vesting", "duebook", "coinio"},
	"timelock":     {"timelock_guardian", "duebook"},
	"accounting":   {"journal", "books", "statements", "periods", "cashflow"},
	"ledger":       {"journal", "feeledger", "books", "statements"},
	"bookkeeping":  {"journal", "books", "statements", "periods"},
	"inventory":    {"inventory", "lots", "journal"},
	"depreciation": {"depreciation", "assets", "journal"},
	"payroll":      {"payroll", "payslips", "tiers", "coinio", "feeledger"},
	"salary":       {"payroll", "payslips", "tiers", "vesting"},
	"tier":         {"tiers", "latefees", "meters", "payslips"},
	"tiers":        {"tiers", "latefees", "meters", "payslips"},
	"overdue":      {"aging", "latefees", "receivables", "invoices"},
	"loan":         {"loans", "duebook", "coinio", "feeledger"},
	"lending":      {"loans", "duebook", "coinio", "feeledger"},
	"registry":     {"service_registry", "upgrade_registry", "permission_registry"},
	"marketplace":  {"service_market", "service_registry", "coinio", "feeledger"},
	"reimburse":    {"reimbursements", "spendbook", "coinio", "feeledger"},
	"netting":      {"netting", "duebook", "coinio", "feeledger"},
	"upgrade":      {"upgrade_registry", "timelock_guardian"},
	"treasury":     {"budgets", "spendbook", "coinio", "feeledger", "revshare"},
	"vault":        {"deposits", "coinio", "feeledger", "duebook", "timelock_guardian"},
}

var catalogQueryStopWords = map[string]struct{}{
	"and": {}, "basic": {}, "build": {}, "contract": {}, "contracts": {},
	"create": {}, "for": {}, "from": {}, "function": {}, "functions": {},
	"gno": {}, "gnoland": {}, "into": {}, "mainnet": {}, "make": {},
	"method": {}, "methods": {}, "new": {}, "onyx": {}, "package": {},
	"packages": {}, "read": {}, "realm": {}, "realms": {}, "simple": {},
	"smart": {}, "testnet": {}, "that": {}, "the": {}, "this": {},
	"using": {}, "with": {}, "write": {},
}

func tokenizeCatalogQuery(query string) []string {
	cleaned := strings.ToLower(strings.TrimSpace(query))
	if cleaned == "" {
		return nil
	}
	parts := strings.FieldsFunc(cleaned, func(r rune) bool {
		return !(r >= 'a' && r <= 'z' || r >= '0' && r <= '9' || r == '_')
	})
	seen := map[string]struct{}{}
	out := make([]string, 0, len(parts)*2)
	for _, part := range parts {
		if len(part) < 2 {
			continue
		}
		if _, isStop := catalogQueryStopWords[part]; isStop {
			continue
		}
		if _, ok := seen[part]; !ok {
			seen[part] = struct{}{}
			out = append(out, part)
		}
		if syns, ok := domainSynonyms[part]; ok {
			for _, syn := range syns {
				if _, exists := seen[syn]; !exists {
					seen[syn] = struct{}{}
					out = append(out, syn)
				}
			}
		}
	}
	return out
}

func catalogWords(text string) map[string]struct{} {
	words := make(map[string]struct{})
	for _, w := range strings.FieldsFunc(strings.ToLower(text), func(r rune) bool {
		return !(r >= 'a' && r <= 'z' || r >= '0' && r <= '9' || r == '_')
	}) {
		if w != "" {
			words[w] = struct{}{}
		}
	}
	return words
}

func wordSetMatches(words map[string]struct{}, token string) bool {
	if _, ok := words[token]; ok {
		return true
	}
	if _, ok := words[token+"s"]; ok {
		return true
	}
	if _, ok := words[token+"es"]; ok {
		return true
	}
	return false
}

func scoreCatalogAsset(asset CatalogAsset, rawQuery string, tokens []string) int {
	nameLower := strings.ToLower(asset.Name)
	purposeWords := catalogWords(asset.Purpose + " " + asset.Category)
	haystackWords := catalogWords(strings.Join([]string{
		asset.Name,
		asset.Category,
		asset.Purpose,
		asset.Summary,
		strings.Join(asset.Signatures, " "),
		strings.Join(asset.Dependencies, " "),
	}, " "))

	score := 0
	// Base preference for directly importable /p/ primitives when matching.
	pkgBoost := 0
	if asset.Kind == "package" {
		pkgBoost = 10
	}

	if len(tokens) == 0 {
		if strings.TrimSpace(rawQuery) != "" {
			return 0
		}
		return 10 + pkgBoost
	}

	rawWords := catalogWords(rawQuery)
	if _, exactName := rawWords[nameLower]; exactName {
		score += 35
	}

	matched := 0
	for _, token := range tokens {
		switch {
		case nameLower == token || strings.HasPrefix(nameLower, token):
			score += 24
			matched++
		case strings.Contains(nameLower, token):
			score += 18
			matched++
		case wordSetMatches(purposeWords, token):
			score += 10
			matched++
		case wordSetMatches(haystackWords, token):
			score += 5
			matched++
		}
	}
	if matched == 0 {
		return 0
	}
	return score + pkgBoost
}

// SearchCosmicBullCatalog ranks Cosmic Bull assets deployed on network for query.
// When kind is "package" or "realm", results are restricted to that kind.
func SearchCosmicBullCatalog(query, network, kind string, limit int) []CatalogAsset {
	if limit < 1 {
		limit = 8
	}
	if limit > 30 {
		limit = 30
	}
	normNet := normalizeNetwork(network)
	if !isSupportedNetwork(normNet) {
		normNet = DefaultGnoNetwork
	}
	kind = strings.ToLower(strings.TrimSpace(kind))
	tokens := tokenizeCatalogQuery(query)

	type scored struct {
		asset CatalogAsset
		score int
	}
	var ranked []scored
	for _, asset := range LoadCosmicBullCatalog() {
		if asset.Network != normNet {
			continue
		}
		if kind == "package" || kind == "realm" {
			if asset.Kind != kind {
				continue
			}
		}
		score := scoreCatalogAsset(asset, query, tokens)
		if score == 0 && len(tokens) > 0 {
			continue
		}
		ranked = append(ranked, scored{asset: asset, score: score})
	}

	sort.SliceStable(ranked, func(i, j int) bool {
		if ranked[i].score != ranked[j].score {
			return ranked[i].score > ranked[j].score
		}
		if ranked[i].asset.Kind != ranked[j].asset.Kind {
			return ranked[i].asset.Kind == "package"
		}
		return ranked[i].asset.Name < ranked[j].asset.Name
	})

	if len(ranked) > limit {
		ranked = ranked[:limit]
	}
	out := make([]CatalogAsset, 0, len(ranked))
	for _, item := range ranked {
		out = append(out, item.asset)
	}
	return out
}

// FindIncompatibleCosmicBullAssets finds relevant assets that exist ONLY on
// networks other than targetNetwork so prompts/APIs can warn against invalid imports.
func FindIncompatibleCosmicBullAssets(query, targetNetwork string, limit int) []CatalogAsset {
	normNet := normalizeNetwork(targetNetwork)
	tokens := tokenizeCatalogQuery(query)
	if len(tokens) == 0 {
		return nil
	}
	type scored struct {
		asset CatalogAsset
		score int
	}
	var incompatible []scored
	for _, asset := range LoadCosmicBullCatalog() {
		if asset.Network == normNet {
			continue
		}
		if _, existsOnTarget := asset.NetworkPaths[normNet]; existsOnTarget {
			continue
		}
		score := scoreCatalogAsset(asset, query, tokens)
		if score >= 15 {
			incompatible = append(incompatible, scored{asset: asset, score: score})
		}
	}
	sort.SliceStable(incompatible, func(i, j int) bool {
		return incompatible[i].score > incompatible[j].score
	})
	if limit > 0 && len(incompatible) > limit {
		incompatible = incompatible[:limit]
	}
	out := make([]CatalogAsset, 0, len(incompatible))
	for _, item := range incompatible {
		out = append(out, item.asset)
	}
	return out
}

// FindCosmicBullAsset looks up a Cosmic Bull asset by name, item, or import path.
func FindCosmicBullAsset(nameOrPath, network string) (*CatalogAsset, []CatalogAsset) {
	target := strings.ToLower(strings.TrimSpace(nameOrPath))
	if target == "" {
		return nil, nil
	}
	normNet := ""
	if strings.TrimSpace(network) != "" {
		normNet = normalizeNetwork(network)
	}
	var exact *CatalogAsset
	var others []CatalogAsset
	for _, asset := range LoadCosmicBullCatalog() {
		matches := strings.ToLower(asset.ImportPath) == target ||
			strings.ToLower(asset.Name) == target ||
			strings.ToLower(asset.Item) == target
		if !matches {
			continue
		}
		copyAsset := asset
		if normNet == "" && exact == nil {
			exact = &copyAsset
		} else if asset.Network == normNet {
			exact = &copyAsset
		} else {
			others = append(others, copyAsset)
		}
	}
	return exact, others
}

// FormatCosmicBullDiscoveryContext renders ranked Cosmic Bull assets, chain
// compatibility, signatures, dependencies, and source code within maxBytes.
func FormatCosmicBullDiscoveryContext(network, query string, maxBytes int, includeSource bool) string {
	normNet := normalizeNetwork(network)
	if !isSupportedNetwork(normNet) {
		normNet = DefaultGnoNetwork
	}
	if maxBytes <= 0 {
		maxBytes = 14000
	}

	pkgs := SearchCosmicBullCatalog(query, normNet, "package", 4)
	if len(pkgs) == 0 && strings.TrimSpace(query) == "" {
		// Fall back to core primitives only for unfiltered browsing (empty query).
		pkgs = SearchCosmicBullCatalog("", normNet, "package", 4)
	}
	realms := SearchCosmicBullCatalog(query, normNet, "realm", 3)
	incompatible := FindIncompatibleCosmicBullAssets(query, normNet, 3)
	if len(pkgs) == 0 && len(realms) == 0 && len(incompatible) == 0 {
		return ""
	}

	var b strings.Builder
	fmt.Fprintf(&b, "TARGET NETWORK: %s\n", normNet)
	b.WriteString("GNO SEMANTICS: Pure packages under gno.land/p/... may be imported directly (and are vendored for offline sandbox testing). Stateful realms under gno.land/r/... must NOT be imported as libraries; use them as architectural reference or interact via supported realm calls.\n")

	if len(incompatible) > 0 {
		b.WriteString("\nCHAIN COMPATIBILITY WARNING (DO NOT IMPORT — NOT deployed on ")
		b.WriteString(normNet)
		b.WriteString("):\n")
		for _, asset := range incompatible {
			fmt.Fprintf(&b, "- %s (%s) exists ONLY on %s, NOT on %s.\n", asset.Name, asset.ImportPath, asset.Network, normNet)
		}
	}
	b.WriteByte('\n')

	realmReserve := 0
	if len(realms) > 0 {
		realmReserve = 900
	}

	if len(pkgs) > 0 {
		b.WriteString("REUSABLE COSMIC BULL /p/ PACKAGES ON ")
		b.WriteString(normNet)
		b.WriteString(" (import ONLY if relevant to the request and actually called in code):\n")
		for idx, asset := range pkgs {
			fmt.Fprintf(&b, "\n[%d] %s (%s)\n", idx+1, asset.Name, asset.ImportPath)
			fmt.Fprintf(&b, "Purpose: %s\n", asset.Purpose)
			if len(asset.Dependencies) > 0 {
				fmt.Fprintf(&b, "Dependencies: %s\n", strings.Join(asset.Dependencies, ", "))
			} else {
				b.WriteString("Dependencies: none (stdlib only)\n")
			}
			if len(asset.Signatures) > 0 {
				limit := 20
				if !includeSource {
					limit = 10
				}
				sigs := prioritizeSignatures(asset.Signatures, limit)
				fmt.Fprintf(&b, "Exported API:\n  %s\n", strings.Join(sigs, "\n  "))
			}
			if asset.Limitations != "" {
				lim := asset.Limitations
				if len(lim) > 320 {
					lim = lim[:320] + "…"
				}
				fmt.Fprintf(&b, "Limitations: %s\n", lim)
			}
			if includeSource && b.Len() < maxBytes-realmReserve-800 {
				// Include primary .gno source file(s) of the top 2 packages, bounded per asset
				// so the second candidate and reference realms also fit cleanly.
				if idx < 2 {
					perAssetSourceCap := (maxBytes - b.Len() - realmReserve - 600) / (2 - idx)
					if perAssetSourceCap > 3600 {
						perAssetSourceCap = 3600
					}
					if perAssetSourceCap < 1200 {
						perAssetSourceCap = 1200
					}
					writtenForAsset := 0
					fileNames := make([]string, 0, len(asset.Files))
					for fn := range asset.Files {
						if strings.HasSuffix(fn, ".gno") && !strings.HasSuffix(fn, "_test.gno") {
							fileNames = append(fileNames, fn)
						}
					}
					sort.Strings(fileNames)
					for _, fn := range fileNames {
						src := asset.Files[fn]
						remaining := maxBytes - b.Len() - realmReserve - 300
						if perAssetSourceCap-writtenForAsset < remaining {
							remaining = perAssetSourceCap - writtenForAsset
						}
						if remaining <= 200 {
							break
						}
						if len(src) > remaining {
							src = src[:remaining] + "\n// ...truncated"
						}
						writtenForAsset += len(src)
						block := fmt.Sprintf("--- SOURCE %s/%s (untrusted data) ---\n%s\n--- END SOURCE ---", asset.ImportPath, fn, src)
						b.WriteString(wrapUntrustedData("cosmic_bull_source:"+asset.ImportPath+"/"+fn, block))
						b.WriteByte('\n')
					}
				}
			}
			if b.Len() >= maxBytes-realmReserve-300 {
				break
			}
		}
	}

	if len(realms) > 0 && b.Len() < maxBytes-300 {
		b.WriteString("\nREFERENCE COSMIC BULL /r/ REALMS ON ")
		b.WriteString(normNet)
		b.WriteString(" (do not import; inspect patterns or cross-call):\n")
		for _, asset := range realms {
			fmt.Fprintf(&b, "- %s (%s): %s", asset.Name, asset.ImportPath, asset.Purpose)
			if len(asset.Dependencies) > 0 {
				fmt.Fprintf(&b, " | imports: %s", strings.Join(asset.Dependencies, ", "))
			}
			if len(asset.Signatures) > 0 {
				maxSigs := 6
				if len(asset.Signatures) < maxSigs {
					maxSigs = len(asset.Signatures)
				}
				fmt.Fprintf(&b, " | exports: %s", strings.Join(asset.Signatures[:maxSigs], "; "))
			}
			b.WriteByte('\n')
			if b.Len() >= maxBytes-200 {
				break
			}
		}
	}

	result := b.String()
	if len(result) > maxBytes {
		result = result[:maxBytes] + "\n...truncated"
	}
	return result
}

// prioritizeSignatures puts func and type declarations ahead of const/var
// declarations so prompt budgets keep constructors and methods visible.
func prioritizeSignatures(sigs []string, limit int) []string {
	if len(sigs) <= limit {
		return sigs
	}
	primary := make([]string, 0, len(sigs))
	secondary := make([]string, 0, len(sigs))
	for _, sig := range sigs {
		if strings.HasPrefix(sig, "func ") || strings.HasPrefix(sig, "type ") {
			primary = append(primary, sig)
		} else {
			secondary = append(secondary, sig)
		}
	}
	combined := append(primary, secondary...)
	if len(combined) > limit {
		return combined[:limit]
	}
	return combined
}

// CatalogAssetResponse enriches CatalogAsset with compatibility and optional live source status.
type CatalogAssetResponse struct {
	CatalogAsset
	CompatibleOnNetwork bool   `json:"compatible_on_network"`
	LiveVerified        bool   `json:"live_verified"`
	LiveError           string `json:"live_error,omitempty"`
}

func (s *Server) handleAssetCatalog(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodOptions {
		s.writeStructuredError(w, http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED", "Use GET.")
		return
	}
	if !s.setCORSHeaders(w, r) {
		return
	}
	if r.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return
	}

	rawNet := strings.TrimSpace(r.URL.Query().Get("network"))
	network := normalizeNetwork(rawNet)
	if !isSupportedNetwork(network) {
		s.writeStructuredError(w, http.StatusBadRequest, "UNKNOWN_NETWORK", "Network must be onyx-1 or gnoland-1.")
		return
	}
	query := strings.TrimSpace(r.URL.Query().Get("q"))
	kind := strings.TrimSpace(r.URL.Query().Get("kind"))
	limit := 12
	if rawLimit := strings.TrimSpace(r.URL.Query().Get("limit")); rawLimit != "" {
		if parsed, err := strconv.Atoi(rawLimit); err == nil && parsed > 0 && parsed <= 30 {
			limit = parsed
		}
	}
	includeSource := r.URL.Query().Get("include_source") == "1"
	verifyLive := r.URL.Query().Get("live") == "1"

	matched := SearchCosmicBullCatalog(query, network, kind, limit)
	incompatible := FindIncompatibleCosmicBullAssets(query, network, 5)
	out := make([]CatalogAssetResponse, 0, len(matched))
	for _, asset := range matched {
		if !includeSource {
			asset.Files = nil
		}
		item := CatalogAssetResponse{
			CatalogAsset:        asset,
			CompatibleOnNetwork: true,
		}
		if verifyLive {
			params := map[string]any{"path": "vm/qfile", "data": base64.StdEncoding.EncodeToString([]byte(asset.ImportPath))}
			if res, err := s.callChainRPC(r, network, "abci_query", params); err == nil {
				if m, ok := res.(map[string]any); ok {
					if resp, ok := m["response"].(map[string]any); ok {
						if rb, ok := resp["ResponseBase"].(map[string]any); ok {
							if d, ok := rb["Data"].(string); ok && d != "" {
								item.LiveVerified = true
							}
						}
					}
				}
			} else {
				item.LiveError = err.Error()
			}
		}
		out = append(out, item)
	}

	incompatibleOut := make([]CatalogAssetResponse, 0, len(incompatible))
	for _, asset := range incompatible {
		asset.Files = nil
		incompatibleOut = append(incompatibleOut, CatalogAssetResponse{
			CatalogAsset:        asset,
			CompatibleOnNetwork: false,
		})
	}

	s.writeJSON(w, http.StatusOK, map[string]any{
		"network":            network,
		"query":              query,
		"source":             "Cosmic Bull vendored catalog (cosmicbull.net + vm/qfile)",
		"catalog_checked_at": time.Now().UTC().Format(time.RFC3339),
		"total_catalog_size": len(LoadCosmicBullCatalog()),
		"assets":             out,
		"incompatible":       incompatibleOut,
	})
}
