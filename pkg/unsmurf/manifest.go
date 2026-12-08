package unsmurf

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"os"
	"time"
)

// ManifestSchemaVersion is the puppet-data schema version this build of the
// aggregator publishes. Clients compare it against the schema they support
// before trusting a cached generation.
const ManifestSchemaVersion = 2

// ManifestFile describes one published static file by content hash.
type ManifestFile struct {
	SHA256 string `json:"sha256"`
	Size   int64  `json:"size"`
}

// DataManifest is written to static/manifest.json by every aggregator run
// that publishes data. It lets clients answer "has anything changed since
// the generation I have cached?" with a ~300-byte request instead of
// re-downloading the multi-megabyte puppet/current-nations payloads, and
// it guarantees both files are always consumed from the same generation.
type DataManifest struct {
	SchemaVersion int                     `json:"schemaVersion"`
	GeneratedAt   string                  `json:"generatedAt"`
	Generation    string                  `json:"generation"`
	Files         map[string]ManifestFile `json:"files"`
}

// writeManifest hashes the currently published puppetData.json and
// currentNations.json (whichever exist) and atomically writes the manifest.
// It is called at the end of both the nations and sheets updates, so the
// manifest always describes the files on disk after a run; the workflow
// pushes only after both steps, keeping publication atomic.
func writeManifest(paths Paths) error {
	files := make(map[string]ManifestFile)
	candidates := map[string]string{
		"puppetData.json":     paths.PuppetJSON(),
		"currentNations.json": paths.CurrentNationsJSON(),
	}
	for name, path := range candidates {
		info, err := os.Stat(path)
		if err != nil {
			if os.IsNotExist(err) {
				continue
			}
			return fmt.Errorf("stat %s: %w", path, err)
		}
		if info.Size() == 0 {
			continue
		}
		sum, err := hashFileSHA256(path)
		if err != nil {
			return err
		}
		files[name] = ManifestFile{SHA256: sum, Size: info.Size()}
	}
	if len(files) == 0 {
		return nil
	}

	manifest := DataManifest{
		SchemaVersion: ManifestSchemaVersion,
		GeneratedAt:   time.Now().UTC().Format(time.RFC3339),
		Generation: fmt.Sprintf("%s:%s",
			files["puppetData.json"].SHA256,
			files["currentNations.json"].SHA256),
		Files: files,
	}
	content, err := marshalJSON(manifest)
	if err != nil {
		return err
	}
	if err := writeFile(paths.Manifest, content); err != nil {
		return fmt.Errorf("write manifest: %w", err)
	}
	return nil
}

func hashFileSHA256(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", fmt.Errorf("open %s: %w", path, err)
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", fmt.Errorf("hash %s: %w", path, err)
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}
