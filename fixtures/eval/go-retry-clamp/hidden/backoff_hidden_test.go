package backoff

import "testing"

func TestBackoffMsEdgeCases(t *testing.T) {
	if got := BackoffMs(100, 500, 10); got != 500 {
		t.Fatalf("clamp: got %d, want 500", got)
	}
	if got := BackoffMs(100, 50, 0); got != 50 {
		t.Fatalf("base > max: got %d, want 50", got)
	}
	if got := BackoffMs(100, 500, -3); got != 100 {
		t.Fatalf("negative attempt: got %d, want 100", got)
	}
	if got := BackoffMs(0, 500, 2); got != 0 {
		t.Fatalf("zero base: got %d, want 0", got)
	}
	if got := BackoffMs(100, 0, 2); got != 0 {
		t.Fatalf("zero max: got %d, want 0", got)
	}
}
