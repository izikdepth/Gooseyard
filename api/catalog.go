package api

import (
	"bytes"
	"compress/gzip"
	_ "embed"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

//go:embed catalog_data.json.gz
var embeddedCatalogJSONGzip []byte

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

type catalogSourceFile struct {
	name    string
	content string
}

type indexedCatalogAsset struct {
	asset          CatalogAsset
	nameLower      string
	itemLower      string
	importLower    string
	purposeWords   map[string]struct{}
	haystackWords  map[string]struct{}
	depsJoined     string
	sigs10         string
	sigs20         string
	exportsTop6    string
	limTruncated   string
	sourceFiles    []catalogSourceFile
	pkgBoost       int
}

type catalogCacheEntry struct {
	rawJSON  []byte
	gzipJSON []byte
	etag     string
}

var (
	catalogOnce         sync.Once
	catalogData         catalogFile
	indexedCatalog      []indexedCatalogAsset
	catalogByNetKind    map[string][]int
	catalogIncompatNet  map[string][]int
	catalogLookupMap    map[string][]int
	catalogTokenCache   sync.Map
	catalogTokenCount   atomic.Int64
	catalogContextCache sync.Map
	catalogCtxCount     atomic.Int64
	catalogHTTPCache    sync.Map
	catalogHTTPCount    atomic.Int64
)

func loadCatalogFile() catalogFile {
	catalogOnce.Do(func() {
		if len(embeddedCatalogJSONGzip) == 0 {
			return
		}
		zr, err := gzip.NewReader(bytes.NewReader(embeddedCatalogJSONGzip))
		if err != nil {
			return
		}
		raw, err := io.ReadAll(zr)
		_ = zr.Close()
		if err != nil || len(raw) == 0 {
			return
		}
		if json.Unmarshal(raw, &catalogData) != nil {
			return
		}
		buildCatalogIndexes()
	})
	return catalogData
}

func buildCatalogIndexes() {
	n := len(catalogData.Assets)
	indexedCatalog = make([]indexedCatalogAsset, n)
	catalogByNetKind = make(map[string][]int, 8)
	catalogIncompatNet = make(map[string][]int, 4)
	catalogLookupMap = make(map[string][]int, n*3)

	for i, asset := range catalogData.Assets {
		nameLower := strings.ToLower(asset.Name)
		itemLower := strings.ToLower(asset.Item)
		importLower := strings.ToLower(asset.ImportPath)
		purposeWords := catalogWords(asset.Purpose + " " + asset.Category)
		depsJoined := strings.Join(asset.Dependencies, ", ")
		sigsJoined := strings.Join(asset.Signatures, " ")
		haystackWords := catalogWords(strings.Join([]string{
			asset.Name,
			asset.Category,
			asset.Purpose,
			asset.Summary,
			sigsJoined,
			strings.Join(asset.Dependencies, " "),
		}, " "))
		pkgBoost := 0
		if asset.Kind == "package" {
			pkgBoost = 10
		}
		lim := asset.Limitations
		if len(lim) > 320 {
			lim = lim[:320] + "…"
		}
		var sigs10, sigs20, exportsTop6 string
		if len(asset.Signatures) > 0 {
			sigs10 = strings.Join(prioritizeSignatures(asset.Signatures, 10), "\n  ")
			sigs20 = strings.Join(prioritizeSignatures(asset.Signatures, 20), "\n  ")
			maxSigs := 6
			if len(asset.Signatures) < maxSigs {
				maxSigs = len(asset.Signatures)
			}
			exportsTop6 = strings.Join(asset.Signatures[:maxSigs], "; ")
		}
		var srcFiles []catalogSourceFile
		if len(asset.Files) > 0 {
			names := make([]string, 0, len(asset.Files))
			for fn := range asset.Files {
				if strings.HasSuffix(fn, ".gno") && !strings.HasSuffix(fn, "_test.gno") {
					names = append(names, fn)
				}
			}
			sort.Strings(names)
			srcFiles = make([]catalogSourceFile, 0, len(names))
			for _, fn := range names {
				srcFiles = append(srcFiles, catalogSourceFile{name: fn, content: asset.Files[fn]})
			}
		}

		indexedCatalog[i] = indexedCatalogAsset{
			asset:         asset,
			nameLower:     nameLower,
			itemLower:     itemLower,
			importLower:   importLower,
			purposeWords:  purposeWords,
			haystackWords: haystackWords,
			depsJoined:    depsJoined,
			sigs10:        sigs10,
			sigs20:        sigs20,
			exportsTop6:   exportsTop6,
			limTruncated:  lim,
			sourceFiles:   srcFiles,
			pkgBoost:      pkgBoost,
		}

		allKey := asset.Network + "|"
		kindKey := asset.Network + "|" + asset.Kind
		catalogByNetKind[allKey] = append(catalogByNetKind[allKey], i)
		catalogByNetKind[kindKey] = append(catalogByNetKind[kindKey], i)

		for net := range supportedGnoNetworks {
			if asset.Network == net {
				continue
			}
			if _, existsOnTarget := asset.NetworkPaths[net]; !existsOnTarget {
				catalogIncompatNet[net] = append(catalogIncompatNet[net], i)
			}
		}
		for _, k := range []string{importLower, nameLower, itemLower} {
			if k != "" {
				catalogLookupMap[k] = append(catalogLookupMap[k], i)
			}
		}
	}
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
	if cached, ok := catalogTokenCache.Load(cleaned); ok {
		return cached.([]string)
	}
	parts := strings.FieldsFunc(cleaned, func(r rune) bool {
		return !(r >= 'a' && r <= 'z' || r >= '0' && r <= '9' || r == '_')
	})
	seen := make(map[string]struct{}, len(parts)*2)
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
	if catalogTokenCount.Load() < 512 {
		if _, loaded := catalogTokenCache.LoadOrStore(cleaned, out); !loaded {
			catalogTokenCount.Add(1)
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
			if strings.HasSuffix(w, "es") && len(w) > 2 {
				words[w[:len(w)-2]] = struct{}{}
			}
			if strings.HasSuffix(w, "s") && len(w) > 1 {
				words[w[:len(w)-1]] = struct{}{}
			}
		}
	}
	return words
}

func wordSetContainsRawToken(rawLower string, target string) bool {
	idx := 0
	for {
		pos := strings.Index(rawLower[idx:], target)
		if pos < 0 {
			return false
		}
		start := idx + pos
		end := start + len(target)
		leftOK := start == 0 || !isIdentByte(rawLower[start-1])
		rightOK := end == len(rawLower) || !isIdentByte(rawLower[end])
		if leftOK && rightOK {
			return true
		}
		idx = start + 1
	}
}

func isIdentByte(b byte) bool {
	return (b >= 'a' && b <= 'z') || (b >= '0' && b <= '9') || b == '_'
}

func wordSetMatches(words map[string]struct{}, token string) bool {
	_, ok := words[token]
	return ok
}

func scoreIndexedAsset(entry *indexedCatalogAsset, rawLower string, rawHasQuery bool, tokens []string) int {
	if len(tokens) == 0 {
		if rawHasQuery {
			return 0
		}
		return 10 + entry.pkgBoost
	}

	score := 0
	if wordSetContainsRawToken(rawLower, entry.nameLower) {
		score += 35
	}

	matched := 0
	for _, token := range tokens {
		switch {
		case entry.nameLower == token || strings.HasPrefix(entry.nameLower, token):
			score += 24
			matched++
		case strings.Contains(entry.nameLower, token):
			score += 18
			matched++
		case wordSetMatches(entry.purposeWords, token):
			score += 10
			matched++
		case wordSetMatches(entry.haystackWords, token):
			score += 5
			matched++
		}
	}
	if matched == 0 {
		return 0
	}
	return score + entry.pkgBoost
}

func scoreCatalogAsset(asset CatalogAsset, rawQuery string, tokens []string) int {
	entry := indexedCatalogAsset{
		asset:       asset,
		nameLower:   strings.ToLower(asset.Name),
		purposeWords: catalogWords(asset.Purpose + " " + asset.Category),
		haystackWords: catalogWords(strings.Join([]string{
			asset.Name,
			asset.Category,
			asset.Purpose,
			asset.Summary,
			strings.Join(asset.Signatures, " "),
			strings.Join(asset.Dependencies, " "),
		}, " ")),
	}
	if asset.Kind == "package" {
		entry.pkgBoost = 10
	}
	rawLower := strings.ToLower(strings.TrimSpace(rawQuery))
	return scoreIndexedAsset(&entry, rawLower, rawLower != "", tokens)
}

func searchIndexedCatalog(query, normNet, kind string, limit int) []*indexedCatalogAsset {
	loadCatalogFile()
	if kind != "package" && kind != "realm" {
		kind = ""
	}
	indices := catalogByNetKind[normNet+"|"+kind]
	if len(indices) == 0 {
		return nil
	}
	tokens := tokenizeCatalogQuery(query)
	rawLower := strings.ToLower(strings.TrimSpace(query))
	rawHasQuery := rawLower != ""

	type scored struct {
		entry *indexedCatalogAsset
		score int
	}
	ranked := make([]scored, 0, len(indices))
	for _, idx := range indices {
		entry := &indexedCatalog[idx]
		score := scoreIndexedAsset(entry, rawLower, rawHasQuery, tokens)
		if score == 0 && len(tokens) > 0 {
			continue
		}
		ranked = append(ranked, scored{entry: entry, score: score})
	}

	sort.SliceStable(ranked, func(i, j int) bool {
		if ranked[i].score != ranked[j].score {
			return ranked[i].score > ranked[j].score
		}
		if ranked[i].entry.asset.Kind != ranked[j].entry.asset.Kind {
			return ranked[i].entry.asset.Kind == "package"
		}
		return ranked[i].entry.asset.Name < ranked[j].entry.asset.Name
	})

	if len(ranked) > limit {
		ranked = ranked[:limit]
	}
	out := make([]*indexedCatalogAsset, len(ranked))
	for i, item := range ranked {
		out[i] = item.entry
	}
	return out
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
	entries := searchIndexedCatalog(query, normNet, kind, limit)
	out := make([]CatalogAsset, len(entries))
	for i, entry := range entries {
		out[i] = entry.asset
	}
	return out
}

func findIncompatibleIndexedAssets(query, normNet string, limit int) []*indexedCatalogAsset {
	loadCatalogFile()
	tokens := tokenizeCatalogQuery(query)
	if len(tokens) == 0 {
		return nil
	}
	indices := catalogIncompatNet[normNet]
	if len(indices) == 0 {
		return nil
	}
	rawLower := strings.ToLower(strings.TrimSpace(query))
	rawHasQuery := rawLower != ""

	type scored struct {
		entry *indexedCatalogAsset
		score int
	}
	var incompatible []scored
	for _, idx := range indices {
		entry := &indexedCatalog[idx]
		score := scoreIndexedAsset(entry, rawLower, rawHasQuery, tokens)
		if score >= 15 {
			incompatible = append(incompatible, scored{entry: entry, score: score})
		}
	}
	sort.SliceStable(incompatible, func(i, j int) bool {
		return incompatible[i].score > incompatible[j].score
	})
	if limit > 0 && len(incompatible) > limit {
		incompatible = incompatible[:limit]
	}
	out := make([]*indexedCatalogAsset, len(incompatible))
	for i, item := range incompatible {
		out[i] = item.entry
	}
	return out
}

// FindIncompatibleCosmicBullAssets finds relevant assets that exist ONLY on
// networks other than targetNetwork so prompts/APIs can warn against invalid imports.
func FindIncompatibleCosmicBullAssets(query, targetNetwork string, limit int) []CatalogAsset {
	normNet := normalizeNetwork(targetNetwork)
	entries := findIncompatibleIndexedAssets(query, normNet, limit)
	out := make([]CatalogAsset, len(entries))
	for i, entry := range entries {
		out[i] = entry.asset
	}
	return out
}

// FindCosmicBullAsset looks up a Cosmic Bull asset by name, item, or import path.
func FindCosmicBullAsset(nameOrPath, network string) (*CatalogAsset, []CatalogAsset) {
	loadCatalogFile()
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
	for _, idx := range catalogLookupMap[target] {
		asset := indexedCatalog[idx].asset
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
	cacheKey := normNet + "|" + strconv.Itoa(maxBytes) + "|" + strconv.FormatBool(includeSource) + "|" + strings.ToLower(strings.TrimSpace(query))
	if cached, ok := catalogContextCache.Load(cacheKey); ok {
		return cached.(string)
	}

	pkgs := searchIndexedCatalog(query, normNet, "package", 4)
	if len(pkgs) == 0 && strings.TrimSpace(query) == "" {
		pkgs = searchIndexedCatalog("", normNet, "package", 4)
	}
	realms := searchIndexedCatalog(query, normNet, "realm", 3)
	incompatible := findIncompatibleIndexedAssets(query, normNet, 3)
	if len(pkgs) == 0 && len(realms) == 0 && len(incompatible) == 0 {
		return ""
	}

	var b strings.Builder
	b.Grow(maxBytes)
	fmt.Fprintf(&b, "TARGET NETWORK: %s\n", normNet)
	b.WriteString("GNO SEMANTICS: Pure packages under gno.land/p/... may be imported directly (and are vendored for offline sandbox testing). Stateful realms under gno.land/r/... must NOT be imported as libraries; use them as architectural reference or interact via supported realm calls.\n")

	if len(incompatible) > 0 {
		b.WriteString("\nCHAIN COMPATIBILITY WARNING (DO NOT IMPORT — NOT deployed on ")
		b.WriteString(normNet)
		b.WriteString("):\n")
		for _, entry := range incompatible {
			fmt.Fprintf(&b, "- %s (%s) exists ONLY on %s, NOT on %s.\n", entry.asset.Name, entry.asset.ImportPath, entry.asset.Network, normNet)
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
		for idx, entry := range pkgs {
			asset := entry.asset
			fmt.Fprintf(&b, "\n[%d] %s (%s)\n", idx+1, asset.Name, asset.ImportPath)
			fmt.Fprintf(&b, "Purpose: %s\n", asset.Purpose)
			if entry.depsJoined != "" {
				fmt.Fprintf(&b, "Dependencies: %s\n", entry.depsJoined)
			} else {
				b.WriteString("Dependencies: none (stdlib only)\n")
			}
			if includeSource && entry.sigs20 != "" {
				fmt.Fprintf(&b, "Exported API:\n  %s\n", entry.sigs20)
			} else if !includeSource && entry.sigs10 != "" {
				fmt.Fprintf(&b, "Exported API:\n  %s\n", entry.sigs10)
			}
			if entry.limTruncated != "" {
				fmt.Fprintf(&b, "Limitations: %s\n", entry.limTruncated)
			}
			if includeSource && b.Len() < maxBytes-realmReserve-800 && idx < 2 {
				perAssetSourceCap := (maxBytes - b.Len() - realmReserve - 600) / (2 - idx)
				if perAssetSourceCap > 3600 {
					perAssetSourceCap = 3600
				}
				if perAssetSourceCap < 1200 {
					perAssetSourceCap = 1200
				}
				writtenForAsset := 0
				for _, sf := range entry.sourceFiles {
					src := sf.content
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
					block := fmt.Sprintf("--- SOURCE %s/%s (untrusted data) ---\n%s\n--- END SOURCE ---", asset.ImportPath, sf.name, src)
					b.WriteString(wrapUntrustedData("cosmic_bull_source:"+asset.ImportPath+"/"+sf.name, block))
					b.WriteByte('\n')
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
		for _, entry := range realms {
			asset := entry.asset
			fmt.Fprintf(&b, "- %s (%s): %s", asset.Name, asset.ImportPath, asset.Purpose)
			if entry.depsJoined != "" {
				fmt.Fprintf(&b, " | imports: %s", entry.depsJoined)
			}
			if entry.exportsTop6 != "" {
				fmt.Fprintf(&b, " | exports: %s", entry.exportsTop6)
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
	if catalogCtxCount.Load() < 512 {
		if _, loaded := catalogContextCache.LoadOrStore(cacheKey, result); !loaded {
			catalogCtxCount.Add(1)
		}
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

	if !verifyLive {
		cacheKey := network + "|" + kind + "|" + strconv.Itoa(limit) + "|" + strconv.FormatBool(includeSource) + "|" + query
		if cachedAny, ok := catalogHTTPCache.Load(cacheKey); ok {
			entry := cachedAny.(*catalogCacheEntry)
			writeCachedJSON(w, r, entry.rawJSON, entry.gzipJSON, entry.etag)
			return
		}
		entry := buildCatalogHTTPResponse(network, query, kind, limit, includeSource)
		if catalogHTTPCount.Load() < 512 {
			if _, loaded := catalogHTTPCache.LoadOrStore(cacheKey, entry); !loaded {
				catalogHTTPCount.Add(1)
			}
		}
		writeCachedJSON(w, r, entry.rawJSON, entry.gzipJSON, entry.etag)
		return
	}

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

func buildCatalogHTTPResponse(network, query, kind string, limit int, includeSource bool) *catalogCacheEntry {
	matched := SearchCosmicBullCatalog(query, network, kind, limit)
	incompatible := FindIncompatibleCosmicBullAssets(query, network, 5)
	out := make([]CatalogAssetResponse, 0, len(matched))
	for _, asset := range matched {
		if !includeSource {
			asset.Files = nil
		}
		out = append(out, CatalogAssetResponse{
			CatalogAsset:        asset,
			CompatibleOnNetwork: true,
		})
	}
	incompatibleOut := make([]CatalogAssetResponse, 0, len(incompatible))
	for _, asset := range incompatible {
		asset.Files = nil
		incompatibleOut = append(incompatibleOut, CatalogAssetResponse{
			CatalogAsset:        asset,
			CompatibleOnNetwork: false,
		})
	}
	payload := map[string]any{
		"network":            network,
		"query":              query,
		"source":             "Cosmic Bull vendored catalog (cosmicbull.net + vm/qfile)",
		"catalog_checked_at": loadCatalogFile().GeneratedAt,
		"total_catalog_size": len(LoadCosmicBullCatalog()),
		"assets":             out,
		"incompatible":       incompatibleOut,
	}
	rawJSON, _ := json.Marshal(payload)
	var gzBuf bytes.Buffer
	gz, _ := gzip.NewWriterLevel(&gzBuf, gzip.BestCompression)
	_, _ = gz.Write(rawJSON)
	_ = gz.Close()
	etag := `W/"` + strconv.Itoa(len(rawJSON)) + `-` + strconv.Itoa(len(out)) + `"`
	return &catalogCacheEntry{
		rawJSON:  rawJSON,
		gzipJSON: gzBuf.Bytes(),
		etag:     etag,
	}
}

func writeCachedJSON(w http.ResponseWriter, r *http.Request, rawJSON, gzipJSON []byte, etag string) {
	if etag != "" {
		w.Header().Set("ETag", etag)
		w.Header().Set("Cache-Control", "public, max-age=300")
		if r.Header.Get("If-None-Match") == etag {
			w.WriteHeader(http.StatusNotModified)
			return
		}
	}
	w.Header().Set("Content-Type", "application/json")
	if len(gzipJSON) > 0 && strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") {
		w.Header().Set("Content-Encoding", "gzip")
		w.Header().Set("Vary", "Accept-Encoding")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(gzipJSON)
		return
	}
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(rawJSON)
}
