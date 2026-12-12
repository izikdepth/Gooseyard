package api

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"strings"
	"sync"
	"time"

	"Gooseyard/mcp"
)

const (
	defaultDiscoveryCacheTTL = 5 * time.Minute
	maxDiscoveryCacheEntries = 128
)

type cachedToolEntry struct {
	value     string
	expiresAt time.Time
}

// mcpClientPool keeps a single lazy stdio MCP client open across requests and
// caches read-only discovery tool responses for a short TTL.
type mcpClientPool struct {
	mu     sync.Mutex
	bin    string
	client *mcp.Client

	cacheMu sync.Mutex
	cache   map[string]cachedToolEntry
}

func newMCPClientPool() *mcpClientPool {
	return &mcpClientPool{
		cache: make(map[string]cachedToolEntry, 32),
	}
}

var sharedMCPPool = newMCPClientPool()

func (p *mcpClientPool) acquire(ctx context.Context) (*mcp.Client, error) {
	if p == nil {
		return connectMCPBestEffort(ctx)
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.client != nil {
		return p.client, nil
	}
	binaryPath, err := mcp.ResolveGnomcpBinary()
	if err != nil {
		return nil, err
	}
	client, err := mcp.Connect(ctx, binaryPath)
	if err != nil {
		return nil, err
	}
	p.bin = binaryPath
	p.client = client
	return client, nil
}

func (p *mcpClientPool) invalidate(failed *mcp.Client) {
	if p == nil || failed == nil {
		return
	}
	p.mu.Lock()
	if p.client == failed {
		_ = p.client.Close()
		p.client = nil
	}
	p.mu.Unlock()
}

// Close terminates the pooled MCP subprocess, if running.
func (p *mcpClientPool) Close() error {
	if p == nil {
		return nil
	}
	p.mu.Lock()
	client := p.client
	p.client = nil
	p.mu.Unlock()
	if client != nil {
		return client.Close()
	}
	return nil
}

func isMCPTransportError(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, io.EOF) {
		return true
	}
	lower := strings.ToLower(err.Error())
	return strings.Contains(lower, "broken pipe") ||
		strings.Contains(lower, "connection is closed") ||
		strings.Contains(lower, "client is closing") ||
		strings.Contains(lower, "not connected") ||
		strings.Contains(lower, "eof")
}

// callToolPooled runs toolName on the pooled MCP client, retrying once with a
// fresh MCP subprocess if the underlying stdio transport died.
func (p *mcpClientPool) callTool(ctx context.Context, name string, args any, cacheTTL time.Duration) (string, error) {
	var cacheKey string
	if cacheTTL > 0 {
		rawArgs, _ := json.Marshal(args)
		sum := sha256.Sum256(rawArgs)
		cacheKey = name + ":" + hex.EncodeToString(sum[:12])
		if hit, ok := p.getCached(cacheKey); ok {
			return hit, nil
		}
	}

	var lastErr error
	for attempt := 0; attempt < 2; attempt++ {
		client, err := p.acquire(ctx)
		if err != nil {
			return "", err
		}
		out, callErr := client.CallTool(ctx, name, args)
		if callErr == nil {
			if cacheKey != "" && strings.TrimSpace(out) != "" {
				p.setCached(cacheKey, out, cacheTTL)
			}
			return out, nil
		}
		lastErr = callErr
		if !isMCPTransportError(callErr) {
			return "", callErr
		}
		p.invalidate(client)
	}
	return "", lastErr
}

func (p *mcpClientPool) getCached(key string) (string, bool) {
	now := time.Now()
	p.cacheMu.Lock()
	defer p.cacheMu.Unlock()
	entry, ok := p.cache[key]
	if !ok {
		return "", false
	}
	if now.After(entry.expiresAt) {
		delete(p.cache, key)
		return "", false
	}
	return entry.value, true
}

func (p *mcpClientPool) setCached(key, val string, ttl time.Duration) {
	now := time.Now()
	p.cacheMu.Lock()
	defer p.cacheMu.Unlock()
	if len(p.cache) >= maxDiscoveryCacheEntries {
		for k, v := range p.cache {
			if now.After(v.expiresAt) || len(p.cache) >= maxDiscoveryCacheEntries {
				delete(p.cache, k)
				if len(p.cache) < maxDiscoveryCacheEntries/2 {
					break
				}
			}
		}
	}
	p.cache[key] = cachedToolEntry{value: val, expiresAt: now.Add(ttl)}
}

// callReadOnlyMCPTool routes read-only discovery/audit calls through the shared
// pooled MCP subprocess + TTL cache when no explicit client was supplied.
func callReadOnlyMCPTool(ctx context.Context, client *mcp.Client, name string, args any, ttl time.Duration) (string, error) {
	if client != nil {
		var cacheKey string
		if ttl > 0 {
			rawArgs, _ := json.Marshal(args)
			sum := sha256.Sum256(rawArgs)
			cacheKey = name + ":" + hex.EncodeToString(sum[:12])
			if hit, ok := sharedMCPPool.getCached(cacheKey); ok {
				return hit, nil
			}
		}
		out, err := client.CallTool(ctx, name, args)
		if err == nil && cacheKey != "" && strings.TrimSpace(out) != "" {
			sharedMCPPool.setCached(cacheKey, out, ttl)
		}
		return out, err
	}
	return sharedMCPPool.callTool(ctx, name, args, ttl)
}
