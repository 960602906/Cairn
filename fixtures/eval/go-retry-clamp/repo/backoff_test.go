package backoff

import "testing"

func TestBackoffMsBasic(t *testing.T) {
	if got := BackoffMs(100, 1000, 0); got != 100 {
		t.Fatalf("attempt 0: got %d, want 100", got)
	}
	if got := BackoffMs(100, 1000, 2); got != 400 {
		t.Fatalf("attempt 2: got %d, want 400", got)
	}
}
