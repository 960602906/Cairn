package backoff

func BackoffMs(baseMs, maxMs, attempt int) int {
	delay := baseMs
	for i := 0; i < attempt; i++ {
		delay *= 2
	}
	return delay
}
