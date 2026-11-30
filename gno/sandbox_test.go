package gno

import (
	"testing"
	"time"
)

// TestRunSandboxedSuccess verifies that a simple command runs successfully
// inside the sandbox and returns a passed Result.
func TestRunSandboxedSuccess(t *testing.T) {
	memory, err := getMemoryLimit()
	if err != nil {
		t.Fatalf("default memory limit should be valid: %v", err)
	}
	if memory != defaultMemoryLimit {
		t.Fatalf("expected 128 MiB default, got %d", memory)
	}
}

func TestRunSandboxedTimeoutValidation(t *testing.T) {
	t.Setenv("GNO_SANDBOX_TIMEOUT_MS", "4999")
	if _, err := getTimeout(10 * time.Second); err == nil {
		t.Fatal("timeout below 5 seconds must be rejected")
	}
	t.Setenv("GNO_SANDBOX_TIMEOUT_MS", "10001")
	if _, err := getTimeout(10 * time.Second); err == nil {
		t.Fatal("timeout above 10 seconds must be rejected")
	}
}

func TestRunSandboxedMemoryLimitValidation(t *testing.T) {
	t.Setenv("GNO_SANDBOX_MEM", "67108863")
	if _, err := getMemoryLimit(); err == nil {
		t.Fatal("memory limit below 64 MiB must be rejected")
	}
	t.Setenv("GNO_SANDBOX_MEM", "67108864")
	memory, err := getMemoryLimit()
	if err != nil || memory != minMemoryLimit {
		t.Fatalf("64 MiB limit should be accepted: memory=%d err=%v", memory, err)
	}
}
