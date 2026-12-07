package unsmurf

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"testing"
	"time"
)

func TestUpdateNationStates(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		switch request.URL.Path {
		case "/nations":
			_, _ = fmt.Fprint(writer, "<NATIONS>Yland,Zland,Alpha</NATIONS>")
		case "/members":
			_, _ = fmt.Fprint(writer, "<MEMBERS>Yland,Alpha</MEMBERS>")
		default:
			http.NotFound(writer, request)
		}
	}))
	defer server.Close()

	paths := PathsFor(filepath.Join(t.TempDir(), ".data"))
	config := Config{
		HTTP:   NewHTTPClient(),
		Logger: testLogger(),
		Paths:  paths,
		NationStates: NationStatesConfig{
			NationsURL:     server.URL + "/nations",
			MembersURL:     server.URL + "/members",
			MinNations:     2,
			MinWAMembers:   1,
			ArchiveQuality: 4,
		},
	}

	report, err := config.UpdateNationStates(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if report.Current != 3 || report.All != 3 || report.WA != 2 || !report.WAUpdated {
		t.Fatalf("unexpected report: %+v", report)
	}

	current, err := os.ReadFile(paths.CurrentNations)
	if err != nil {
		t.Fatal(err)
	}
	if string(current) != "alpha\nyland\nzland" {
		t.Fatalf("currentNations = %q", current)
	}

	archive, err := readNationsArchive(paths.AllNations, false)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(archive, []string{"alpha", "yland", "zland"}) {
		t.Fatalf("archive = %v", archive)
	}

	var currentJSON []string
	rawJSON, err := os.ReadFile(paths.CurrentNationsJSON())
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(rawJSON, &currentJSON); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(currentJSON, []string{"alpha", "yland", "zland"}) {
		t.Fatalf("currentNations.json = %v", currentJSON)
	}

	wa, err := readNationSet(paths.WANations)
	if err != nil {
		t.Fatal(err)
	}
	if len(wa) != 2 {
		t.Fatalf("WA set = %v", wa)
	}
	if _, ok := wa["yland"]; !ok {
		t.Fatalf("WA set missing yland: %v", wa)
	}
}

func TestUpdateNationStatesRejectsTruncatedList(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		switch request.URL.Path {
		case "/nations":
			_, _ = fmt.Fprint(writer, "<NATIONS>only_one</NATIONS>")
		case "/members":
			_, _ = fmt.Fprint(writer, "<MEMBERS>only_one</MEMBERS>")
		default:
			http.NotFound(writer, request)
		}
	}))
	defer server.Close()

	config := Config{
		HTTP:   NewHTTPClient(),
		Logger: testLogger(),
		Paths:  PathsFor(filepath.Join(t.TempDir(), ".data")),
		NationStates: NationStatesConfig{
			NationsURL:   server.URL + "/nations",
			MembersURL:   server.URL + "/members",
			MinNations:   10,
			MinWAMembers: 10,
		},
	}

	if _, err := config.UpdateNationStates(context.Background()); err == nil {
		t.Fatal("expected truncated nations error")
	}
}

func TestUpdateNationStatesWithSources(t *testing.T) {
	paths := PathsFor(filepath.Join(t.TempDir(), ".data"))
	config := Config{
		Logger: testLogger(),
		Paths:  paths,
		NationStates: NationStatesConfig{
			NationsSource:  BytesSource([]byte("<NATIONS>Yland,Zland,Alpha</NATIONS>")),
			MembersSource:  BytesSource([]byte("<MEMBERS>Alpha</MEMBERS>")),
			MinNations:     2,
			MinWAMembers:   1,
			ArchiveQuality: 4,
		},
	}

	report, err := config.UpdateNationStates(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if report.Current != 3 || report.All != 3 || report.WA != 1 || !report.WAUpdated {
		t.Fatalf("unexpected report: %+v", report)
	}
}

func TestSeedArchiveDownloadsWhenMissing(t *testing.T) {
	compressed, err := compressBrotli([]byte("old_nation\n"), 4)
	if err != nil {
		t.Fatal(err)
	}

	var allCalls, waCalls int
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		switch request.URL.Path {
		case "/allNations.txt.br":
			allCalls++
			_, _ = writer.Write(compressed)
		case "/currentWANations.txt":
			waCalls++
			_, _ = writer.Write([]byte("wa_one\nwa_two"))
		default:
			http.NotFound(writer, request)
		}
	}))
	defer server.Close()

	paths := PathsFor(filepath.Join(t.TempDir(), ".data"))
	config := Config{
		HTTP:   NewHTTPClient(),
		Logger: testLogger(),
		Paths:  paths,
		NationStates: NationStatesConfig{
			SeedAllNationsURL:      server.URL + "/allNations.txt.br",
			SeedWANationsURL:       server.URL + "/currentWANations.txt",
			MinSeedAllNationsBytes: 1,
			MinSeedWANationsBytes:  1,
		},
	}

	seeded, err := config.SeedArchive(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if !seeded {
		t.Fatal("expected SeedArchive to report seeded=true")
	}
	if allCalls != 1 || waCalls != 1 {
		t.Fatalf("calls = (all=%d, wa=%d), want (1, 1)", allCalls, waCalls)
	}

	archive, err := readNationsArchive(paths.AllNations, false)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(archive, []string{"old_nation"}) {
		t.Fatalf("archive = %v, want [old_nation]", archive)
	}

	waRaw, err := os.ReadFile(paths.WANations)
	if err != nil {
		t.Fatal(err)
	}
	if string(waRaw) != "wa_one\nwa_two" {
		t.Fatalf("WA seed = %q", waRaw)
	}

	// Second call when already present should not hit the network.
	seeded, err = config.SeedArchive(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if seeded {
		t.Fatal("expected SeedArchive to report seeded=false when already present")
	}
	if allCalls != 1 || waCalls != 1 {
		t.Fatalf("calls after second SeedArchive = (all=%d, wa=%d), want (1, 1)", allCalls, waCalls)
	}
}

func TestSeedArchiveRejectsTruncatedOrCorrupt(t *testing.T) {
	validBrotli, err := compressBrotli([]byte("old_nation\n"), 4)
	if err != nil {
		t.Fatal(err)
	}

	cases := []struct {
		name string
		cfg  func(paths Paths) Config
	}{
		{
			name: "truncated allNations",
			cfg: func(paths Paths) Config {
				return Config{
					Logger: testLogger(),
					Paths:  paths,
					NationStates: NationStatesConfig{
						SeedAllNationsSource:   BytesSource(validBrotli),
						MinSeedAllNationsBytes: len(validBrotli) + 10,
					},
				}
			},
		},
		{
			name: "corrupt brotli",
			cfg: func(paths Paths) Config {
				return Config{
					Logger: testLogger(),
					Paths:  paths,
					NationStates: NationStatesConfig{
						SeedAllNationsSource:   BytesSource([]byte("not brotli data")),
						MinSeedAllNationsBytes: 1,
					},
				}
			},
		},
		{
			name: "truncated currentWANations",
			cfg: func(paths Paths) Config {
				return Config{
					Logger: testLogger(),
					Paths:  paths,
					NationStates: NationStatesConfig{
						SeedAllNationsSource:   BytesSource(validBrotli),
						SeedWANationsSource:    BytesSource([]byte("wa")),
						MinSeedAllNationsBytes: 1,
						MinSeedWANationsBytes:  100,
					},
				}
			},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			paths := PathsFor(filepath.Join(t.TempDir(), ".data"))
			cfg := tc.cfg(paths)
			seeded, err := cfg.SeedArchive(context.Background())
			if err == nil {
				t.Fatal("expected SeedArchive to fail")
			}
			if seeded {
				t.Fatal("expected seeded=false on error")
			}
			if _, statErr := os.Stat(paths.AllNations); !os.IsNotExist(statErr) {
				t.Fatalf("expected %s not to exist, got err=%v", paths.AllNations, statErr)
			}
			if _, statErr := os.Stat(paths.WANations); !os.IsNotExist(statErr) {
				t.Fatalf("expected %s not to exist, got err=%v", paths.WANations, statErr)
			}
		})
	}
}

func TestUpdateNationStatesSeedsBeforeFetching(t *testing.T) {
	historicalBrotli, err := compressBrotli([]byte("historical_old\n"), 4)
	if err != nil {
		t.Fatal(err)
	}

	t.Run("seeds and merges before API fetch", func(t *testing.T) {
		var nationsCalls int
		server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
			switch request.URL.Path {
			case "/allNations.txt.br":
				_, _ = writer.Write(historicalBrotli)
			case "/currentWANations.txt":
				_, _ = writer.Write([]byte("alpha"))
			case "/nations":
				nationsCalls++
				_, _ = fmt.Fprint(writer, "<NATIONS>Yland,Zland,Alpha</NATIONS>")
			case "/members":
				_, _ = fmt.Fprint(writer, "<MEMBERS>Alpha</MEMBERS>")
			default:
				http.NotFound(writer, request)
			}
		}))
		defer server.Close()

		paths := PathsFor(filepath.Join(t.TempDir(), ".data"))
		config := Config{
			HTTP:   NewHTTPClient(),
			Logger: testLogger(),
			Paths:  paths,
			NationStates: NationStatesConfig{
				NationsURL:             server.URL + "/nations",
				MembersURL:             server.URL + "/members",
				SeedAllNationsURL:      server.URL + "/allNations.txt.br",
				SeedWANationsURL:       server.URL + "/currentWANations.txt",
				MinSeedAllNationsBytes: 1,
				MinSeedWANationsBytes:  1,
				MinNations:             2,
				MinWAMembers:           1,
				ArchiveQuality:         4,
			},
		}

		report, err := config.UpdateNationStates(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		if !report.ArchiveSeeded {
			t.Fatal("expected report.ArchiveSeeded=true")
		}
		if nationsCalls != 1 {
			t.Fatalf("nationsCalls = %d, want 1", nationsCalls)
		}
		if report.Current != 3 || report.All != 4 {
			t.Fatalf("unexpected counts: %+v", report)
		}

		archive, err := readNationsArchive(paths.AllNations, false)
		if err != nil {
			t.Fatal(err)
		}
		want := []string{"alpha", "historical_old", "yland", "zland"}
		if !reflect.DeepEqual(archive, want) {
			t.Fatalf("archive = %v, want %v", archive, want)
		}
	})

	t.Run("seed failure aborts before nations fetch", func(t *testing.T) {
		var nationsCalls int
		server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
			switch request.URL.Path {
			case "/allNations.txt.br":
				writer.WriteHeader(http.StatusInternalServerError)
			case "/nations":
				nationsCalls++
				_, _ = fmt.Fprint(writer, "<NATIONS>Yland,Zland,Alpha</NATIONS>")
			default:
				http.NotFound(writer, request)
			}
		}))
		defer server.Close()

		client := NewHTTPClient()
		client.Logger = testLogger()
		client.MaxRetries = 0

		config := Config{
			HTTP:   client,
			Logger: testLogger(),
			Paths:  PathsFor(filepath.Join(t.TempDir(), ".data")),
			NationStates: NationStatesConfig{
				NationsURL:        server.URL + "/nations",
				MembersURL:        server.URL + "/members",
				SeedAllNationsURL: server.URL + "/allNations.txt.br",
				MinNations:        2,
				MinWAMembers:      1,
			},
		}

		if _, err := config.UpdateNationStates(context.Background()); err == nil {
			t.Fatal("expected error when archive seed fails")
		}
		if nationsCalls != 0 {
			t.Fatalf("nationsCalls = %d, want 0 (seed failure should abort before API fetch)", nationsCalls)
		}
	})
}

func TestUpdateNationStatesPropagatesLockoutToWA(t *testing.T) {
	var nationsCalls, waCalls int
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		switch request.URL.Path {
		case "/nations":
			nationsCalls++
			writer.Header().Set("RateLimit-Remaining", "0")
			writer.Header().Set("RateLimit-Reset", "900")
			_, _ = fmt.Fprint(writer, "<NATIONS>Yland,Zland,Alpha</NATIONS>")
		case "/members":
			waCalls++
			_, _ = fmt.Fprint(writer, "<MEMBERS>Alpha</MEMBERS>")
		default:
			http.NotFound(writer, request)
		}
	}))
	defer server.Close()

	client := NewHTTPClient()
	client.Logger = testLogger()
	client.MaxRetryAfter = 100 * time.Millisecond

	config := Config{
		HTTP:   client,
		Logger: testLogger(),
		Paths:  PathsFor(filepath.Join(t.TempDir(), ".data")),
		NationStates: NationStatesConfig{
			NationsURL:     server.URL + "/nations",
			MembersURL:     server.URL + "/members",
			MinNations:     2,
			MinWAMembers:   1,
			ArchiveQuality: 4,
		},
	}

	report, err := config.UpdateNationStates(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if nationsCalls != 1 {
		t.Fatalf("nationsCalls = %d, want 1", nationsCalls)
	}
	if waCalls != 0 {
		t.Fatalf("waCalls = %d, want 0 (lockout from /nations should block /members)", waCalls)
	}
	if report.WAUpdated || report.Current != 3 {
		t.Fatalf("unexpected report: %+v", report)
	}
}
