package unsmurf

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func sha256Hex(content string) string {
	sum := sha256.Sum256([]byte(content))
	return hex.EncodeToString(sum[:])
}

func TestWriteManifestHashesPublishedFiles(t *testing.T) {
	paths := PathsFor(t.TempDir())
	if err := os.MkdirAll(filepath.Dir(paths.PuppetData), 0o755); err != nil {
		t.Fatal(err)
	}
	puppet := `{"version":2,"masters":[],"sheets":[],"puppets":[]}`
	nations := `["testlandia","k16"]`
	if err := os.WriteFile(paths.PuppetJSON(), []byte(puppet), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(paths.CurrentNationsJSON(), []byte(nations), 0o644); err != nil {
		t.Fatal(err)
	}

	if err := writeManifest(paths); err != nil {
		t.Fatalf("writeManifest: %v", err)
	}

	raw, err := os.ReadFile(paths.Manifest)
	if err != nil {
		t.Fatalf("read manifest: %v", err)
	}
	var manifest DataManifest
	if err := json.Unmarshal(raw, &manifest); err != nil {
		t.Fatalf("parse manifest: %v", err)
	}
	if manifest.SchemaVersion != ManifestSchemaVersion {
		t.Errorf("schemaVersion = %d, want %d", manifest.SchemaVersion, ManifestSchemaVersion)
	}
	if got, want := manifest.Files["puppetData.json"].SHA256, sha256Hex(puppet); got != want {
		t.Errorf("puppetData.json sha256 = %s, want %s", got, want)
	}
	if got, want := manifest.Files["currentNations.json"].SHA256, sha256Hex(nations); got != want {
		t.Errorf("currentNations.json sha256 = %s, want %s", got, want)
	}
	if got, want := manifest.Files["puppetData.json"].Size, int64(len(puppet)); got != want {
		t.Errorf("puppetData.json size = %d, want %d", got, want)
	}
	wantGeneration := sha256Hex(puppet) + ":" + sha256Hex(nations)
	if manifest.Generation != wantGeneration {
		t.Errorf("generation = %q, want %q", manifest.Generation, wantGeneration)
	}
	if !strings.Contains(manifest.GeneratedAt, "T") {
		t.Errorf("generatedAt = %q, want RFC3339 timestamp", manifest.GeneratedAt)
	}
}

func TestWriteManifestSkipsMissingFiles(t *testing.T) {
	paths := PathsFor(t.TempDir())
	if err := os.MkdirAll(filepath.Dir(paths.PuppetData), 0o755); err != nil {
		t.Fatal(err)
	}
	// Only puppet data exists (e.g. a sheets-only run before nations ran).
	if err := os.WriteFile(paths.PuppetJSON(), []byte("{}"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := writeManifest(paths); err != nil {
		t.Fatalf("writeManifest: %v", err)
	}
	raw, err := os.ReadFile(paths.Manifest)
	if err != nil {
		t.Fatalf("read manifest: %v", err)
	}
	var manifest DataManifest
	if err := json.Unmarshal(raw, &manifest); err != nil {
		t.Fatalf("parse manifest: %v", err)
	}
	if len(manifest.Files) != 1 {
		t.Fatalf("files = %v, want exactly puppetData.json", manifest.Files)
	}
	if _, ok := manifest.Files["puppetData.json"]; !ok {
		t.Errorf("expected puppetData.json entry, got %v", manifest.Files)
	}
}

func TestWriteManifestWithNoFilesWritesNothing(t *testing.T) {
	paths := PathsFor(t.TempDir())
	if err := writeManifest(paths); err != nil {
		t.Fatalf("writeManifest: %v", err)
	}
	if _, err := os.Stat(paths.Manifest); !os.IsNotExist(err) {
		t.Errorf("manifest should not exist when no data files do; stat err = %v", err)
	}
}
