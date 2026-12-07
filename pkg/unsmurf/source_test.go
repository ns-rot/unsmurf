package unsmurf

import (
	"bytes"
	"compress/gzip"
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestDecodeBody(t *testing.T) {
	plain := []byte("plain text")
	if got, err := DecodeBody(plain); err != nil || !bytes.Equal(got, plain) {
		t.Fatalf("DecodeBody plain = %q, %v", got, err)
	}

	var buffer bytes.Buffer
	writer := gzip.NewWriter(&buffer)
	if _, err := writer.Write([]byte("compressed text")); err != nil {
		t.Fatal(err)
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	got, err := DecodeBody(buffer.Bytes())
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != "compressed text" {
		t.Fatalf("DecodeBody gzip = %q", got)
	}
}

func TestHTTPClientRetries(t *testing.T) {
	attempts := 0
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		attempts++
		if request.UserAgent() != DefaultUserAgent {
			t.Errorf("User-Agent = %q", request.UserAgent())
		}
		if attempts == 1 {
			writer.Header().Set("Retry-After", "0")
			writer.WriteHeader(http.StatusTooManyRequests)
			return
		}
		_, _ = writer.Write([]byte("ok"))
	}))
	defer server.Close()

	client := NewHTTPClient()
	client.Logger = testLogger()
	client.MaxRetries = 2
	client.BaseDelay = time.Millisecond
	client.MaxDelay = time.Millisecond

	data, err := client.Fetch(context.Background(), server.URL)
	if err != nil {
		t.Fatal(err)
	}
	if string(data) != "ok" {
		t.Fatalf("body = %q", data)
	}
	if attempts != 2 {
		t.Fatalf("attempts = %d, want 2", attempts)
	}
}

func TestHTTPClientRetryDelayRespectsRetryAfterAboveMaxDelay(t *testing.T) {
	client := NewHTTPClient()
	client.MaxDelay = 8 * time.Second
	client.MaxRetryAfter = 2 * time.Minute

	res := &http.Response{Header: http.Header{"Retry-After": []string{"30"}}}
	delay, rawDelay, fromHeader := client.retryDelay(res, 0)
	want := 30*time.Second + 250*time.Millisecond
	if !fromHeader || rawDelay != 30*time.Second || delay != want {
		t.Fatalf("retryDelay = (%v, %v, %t), want (%v, 30s, true)", delay, rawDelay, fromHeader, want)
	}

	// Server-requested delays above MaxRetryAfter are returned unclamped so
	// fetchWithUserAgent can fail fast rather than sleeping or retrying early.
	res = &http.Response{Header: http.Header{"X-Retry-After": []string{"999"}}}
	delay, rawDelay, fromHeader = client.retryDelay(res, 0)
	wantRaw := 999 * time.Second
	wantFull := wantRaw + 250*time.Millisecond
	if !fromHeader || rawDelay != wantRaw || delay != wantFull {
		t.Fatalf("unclamped retryDelay = (%v, %v, %t), want (%v, %v, true)", delay, rawDelay, fromHeader, wantFull, wantRaw)
	}
}

func TestHTTPClientZeroMaxRetriesDisablesRetries(t *testing.T) {
	attempts := 0
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		attempts++
		writer.WriteHeader(http.StatusTooManyRequests)
	}))
	defer server.Close()

	client := NewHTTPClient()
	client.Logger = testLogger()
	client.MaxRetries = 0

	if _, err := client.Fetch(context.Background(), server.URL); err == nil {
		t.Fatal("expected error")
	}
	if attempts != 1 {
		t.Fatalf("attempts = %d, want 1", attempts)
	}
}

func TestHTTPClientProactiveRateLimitWait(t *testing.T) {
	calls := 0
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		calls++
		if calls == 1 {
			writer.Header().Set("RateLimit-Remaining", "0")
			writer.Header().Set("RateLimit-Reset", "1")
		}
		_, _ = writer.Write([]byte("ok"))
	}))
	defer server.Close()

	client := NewHTTPClient()
	client.Logger = testLogger()

	if _, err := client.Fetch(context.Background(), server.URL); err != nil {
		t.Fatal(err)
	}

	// Second request with an already-short deadline should hit the proactive wait.
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	if _, err := client.Fetch(ctx, server.URL); err == nil {
		t.Fatal("expected proactive rate-limit wait to time out under 50ms deadline")
	}
	if calls != 1 {
		t.Fatalf("calls = %d, want 1 (blocked before second request)", calls)
	}
}

func TestHTTPClientRetryTakesMaxOfHeaders(t *testing.T) {
	headers := make(http.Header)
	headers.Set("Retry-After", "10")
	headers.Set("RateLimit-Reset", "20")
	res := &http.Response{Header: headers}
	delay, ok := parseRetryHeaders(res, "Retry-After", "X-Retry-After", "RateLimit-Reset", "X-RateLimit-Reset")
	if !ok || delay != 20*time.Second {
		t.Fatalf("parseRetryHeaders = (%v, %t), want (20s, true)", delay, ok)
	}

	attempts := 0
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		attempts++
		if attempts == 1 {
			writer.Header().Set("Retry-After", "0")
			writer.Header().Set("RateLimit-Reset", "1")
			writer.WriteHeader(http.StatusTooManyRequests)
			return
		}
		_, _ = writer.Write([]byte("ok"))
	}))
	defer server.Close()

	client := NewHTTPClient()
	client.Logger = testLogger()
	client.MaxRetries = 2

	started := time.Now()
	body, err := client.Fetch(context.Background(), server.URL)
	elapsed := time.Since(started)
	if err != nil {
		t.Fatal(err)
	}
	if string(body) != "ok" {
		t.Fatalf("body = %q, want ok", body)
	}
	if attempts != 2 {
		t.Fatalf("attempts = %d, want 2", attempts)
	}
	if elapsed < time.Second {
		t.Fatalf("elapsed = %v, expected >= 1s from max(Retry-After=0, RateLimit-Reset=1)", elapsed)
	}
}

func TestHTTPClientLockoutFailsFastWithoutSleeping(t *testing.T) {
	attempts := 0
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		attempts++
		writer.Header().Set("Retry-After", "900")
		writer.WriteHeader(http.StatusTooManyRequests)
	}))
	defer server.Close()

	client := NewHTTPClient()
	client.Logger = testLogger()
	client.MaxRetries = 4
	client.MaxRetryAfter = 100 * time.Millisecond

	start := time.Now()
	if _, err := client.Fetch(context.Background(), server.URL); err == nil {
		t.Fatal("expected lockout error on first call")
	}
	if elapsed := time.Since(start); elapsed >= 100*time.Millisecond {
		t.Fatalf("first lockout call slept %v; expected fail-fast < 100ms", elapsed)
	}
	if attempts != 1 {
		t.Fatalf("attempts = %d, want 1", attempts)
	}

	start = time.Now()
	if _, err := client.Fetch(context.Background(), server.URL); err == nil {
		t.Fatal("expected lockout error on second call")
	}
	if elapsed := time.Since(start); elapsed >= 100*time.Millisecond {
		t.Fatalf("second lockout call slept %v; expected fail-fast < 100ms", elapsed)
	}
	if attempts != 1 {
		t.Fatalf("attempts = %d, want 1 (lockout should block second request before dialing)", attempts)
	}
}

func TestHTTPClientProactiveLockoutFailsFast(t *testing.T) {
	calls := 0
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		calls++
		writer.Header().Set("RateLimit-Remaining", "0")
		writer.Header().Set("RateLimit-Reset", "900")
		_, _ = writer.Write([]byte("ok"))
	}))
	defer server.Close()

	client := NewHTTPClient()
	client.Logger = testLogger()
	client.MaxRetryAfter = 100 * time.Millisecond

	body, err := client.Fetch(context.Background(), server.URL)
	if err != nil {
		t.Fatal(err)
	}
	if string(body) != "ok" {
		t.Fatalf("body = %q, want ok", body)
	}

	start := time.Now()
	if _, err := client.Fetch(context.Background(), server.URL); err == nil {
		t.Fatal("expected proactive lockout error on second call")
	}
	if elapsed := time.Since(start); elapsed >= 100*time.Millisecond {
		t.Fatalf("proactive lockout slept %v; expected fail-fast < 100ms", elapsed)
	}
	if calls != 1 {
		t.Fatalf("calls = %d, want 1", calls)
	}
}

func TestHTTPClientCumulativeWaitBudget(t *testing.T) {
	attempts := 0
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		attempts++
		writer.Header().Set("Retry-After", "1")
		writer.WriteHeader(http.StatusTooManyRequests)
	}))
	defer server.Close()

	client := NewHTTPClient()
	client.Logger = testLogger()
	client.MaxRetries = 4
	client.MaxRetryAfter = 1500 * time.Millisecond

	start := time.Now()
	_, err := client.Fetch(context.Background(), server.URL)
	elapsed := time.Since(start)
	if err == nil {
		t.Fatal("expected cumulative wait budget error")
	}
	if attempts != 2 {
		t.Fatalf("attempts = %d, want 2", attempts)
	}
	if elapsed < 1100*time.Millisecond || elapsed >= 2200*time.Millisecond {
		t.Fatalf("elapsed = %v, expected one ~1.25s sleep followed by fail-fast on second 429", elapsed)
	}
}

func TestHTTPClientZeroAndNegativeRateLimitRemaining(t *testing.T) {
	t.Run("negative remaining triggers proactive wait", func(t *testing.T) {
		calls := 0
		server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
			calls++
			writer.Header().Set("RateLimit-Remaining", "-1")
			writer.Header().Set("RateLimit-Reset", "900")
			_, _ = writer.Write([]byte("ok"))
		}))
		defer server.Close()

		client := NewHTTPClient()
		client.Logger = testLogger()
		client.MaxRetryAfter = 100 * time.Millisecond

		if _, err := client.Fetch(context.Background(), server.URL); err != nil {
			t.Fatal(err)
		}
		if _, err := client.Fetch(context.Background(), server.URL); err == nil {
			t.Fatal("expected proactive lockout when RateLimit-Remaining is -1")
		}
		if calls != 1 {
			t.Fatalf("calls = %d, want 1", calls)
		}
	})

	t.Run("positive remaining does not trigger proactive wait", func(t *testing.T) {
		calls := 0
		server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
			calls++
			writer.Header().Set("RateLimit-Remaining", "1")
			writer.Header().Set("RateLimit-Reset", "900")
			_, _ = writer.Write([]byte("ok"))
		}))
		defer server.Close()

		client := NewHTTPClient()
		client.Logger = testLogger()
		client.MaxRetryAfter = 100 * time.Millisecond

		if _, err := client.Fetch(context.Background(), server.URL); err != nil {
			t.Fatal(err)
		}
		if _, err := client.Fetch(context.Background(), server.URL); err != nil {
			t.Fatalf("unexpected error on second call with RateLimit-Remaining=1: %v", err)
		}
		if calls != 2 {
			t.Fatalf("calls = %d, want 2", calls)
		}
	})
}
