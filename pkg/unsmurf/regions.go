package unsmurf

import (
	"bytes"
	"context"
	"encoding/xml"
	"fmt"
	"io"
	"log/slog"
	"math"
	"os"
	"strings"
)

const (
	envRegionSetA = "UNSMURF_SET_A"
	envRegionSetB = "UNSMURF_SET_B"
)

type regionMembership struct {
	regionCount int
	regionOf    map[string]string
	ambiguous   int
	regions     map[string]map[string]struct{}
}

func (c *Config) loadRegionMembership(ctx context.Context) (*regionMembership, error) {
	config := c.Regions
	if config.Source == nil && config.URL == "" {
		return nil, nil
	}

	var (
		raw []byte
		err error
	)
	if config.Source != nil {
		if urlSource, ok := config.Source.(URLSource); ok {
			raw, err = c.httpClient().Fetch(ctx, string(urlSource))
		} else {
			raw, err = config.Source.Fetch(ctx)
		}
	} else {
		raw, err = c.httpClient().Fetch(ctx, config.URL)
	}
	if err != nil {
		return nil, err
	}

	membership := &regionMembership{
		regionOf: make(map[string]string, 350000),
		regions:  make(map[string]map[string]struct{}),
	}
	ambiguous := make(map[string]struct{})
	decoder := xml.NewDecoder(bytes.NewReader(raw))

	for {
		token, err := decoder.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, fmt.Errorf("parse regions xml: %w", err)
		}
		start, ok := token.(xml.StartElement)
		if !ok || start.Name.Local != "REGION" {
			continue
		}
		var entry struct {
			Name      string   `xml:"NAME"`
			Nations   string   `xml:"NATIONS"`
			Embassies []string `xml:"EMBASSIES>EMBASSY"`
		}
		if err := decoder.DecodeElement(&entry, &start); err != nil {
			return nil, fmt.Errorf("parse region element: %w", err)
		}
		region := strings.ToLower(strings.TrimSpace(entry.Name))
		if region == "" {
			continue
		}
		membership.regionCount++
		links := make(map[string]struct{}, len(entry.Embassies))
		for _, rawEmbassy := range entry.Embassies {
			embassy := strings.ToLower(strings.TrimSpace(rawEmbassy))
			if embassy != "" && embassy != region {
				links[embassy] = struct{}{}
			}
		}
		membership.regions[region] = links

		for _, rawNation := range strings.Split(entry.Nations, ":") {
			nation := strings.ToLower(strings.TrimSpace(rawNation))
			if nation == "" {
				continue
			}
			if _, isAmbiguous := ambiguous[nation]; isAmbiguous {
				continue
			}
			if existing, ok := membership.regionOf[nation]; ok && existing != region {
				delete(membership.regionOf, nation)
				ambiguous[nation] = struct{}{}
				continue
			}
			membership.regionOf[nation] = region
		}
	}
	membership.ambiguous = len(ambiguous)
	return membership, nil
}

func loadEnvRegionSet(name string) map[string]struct{} {
	raw := os.Getenv(name)
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	result := make(map[string]struct{})
	for _, part := range strings.FieldsFunc(raw, func(r rune) bool {
		return r == '\n' || r == '\r' || r == ','
	}) {
		value := strings.ToLower(strings.TrimSpace(part))
		if value != "" {
			result[value] = struct{}{}
		}
	}
	return result
}

func (m *regionMembership) coherentSeeds(seeds map[string]struct{}, logger *slog.Logger) map[string]struct{} {
	if len(seeds) == 0 {
		return nil
	}
	present := make(map[string]struct{}, len(seeds))
	for region := range seeds {
		if _, ok := m.regions[region]; ok {
			present[region] = struct{}{}
		} else {
			logger.Warn("region entry excluded", "region", region, "reason", "not_in_snapshot")
		}
	}
	if len(present) <= 1 {
		return present
	}
	linked := make(map[string]struct{}, len(present))
	for region := range present {
		for embassy := range m.regions[region] {
			if _, ok := present[embassy]; ok {
				linked[region] = struct{}{}
				linked[embassy] = struct{}{}
			}
		}
	}
	coherent := make(map[string]struct{}, len(linked))
	for region := range present {
		if _, ok := linked[region]; ok {
			coherent[region] = struct{}{}
		} else {
			logger.Warn("region entry excluded", "region", region, "reason", "no_links_to_other_entries")
		}
	}
	return coherent
}

func (m *regionMembership) adjacency() map[string]map[string]struct{} {
	adj := make(map[string]map[string]struct{}, len(m.regions))
	for region := range m.regions {
		adj[region] = make(map[string]struct{})
	}
	for region, links := range m.regions {
		for embassy := range links {
			if _, ok := m.regions[embassy]; !ok {
				continue
			}
			adj[region][embassy] = struct{}{}
			adj[embassy][region] = struct{}{}
		}
	}
	return adj
}

func (m *regionMembership) deriveTargets(seeds, good map[string]struct{}, logger *slog.Logger) map[string]struct{} {
	if len(seeds) == 0 {
		return nil
	}
	adj := m.adjacency()
	degree := make(map[string]int, len(adj))
	var sum, sumSq float64
	for region, neighbors := range adj {
		d := len(neighbors)
		degree[region] = d
		sum += float64(d)
		sumSq += float64(d) * float64(d)
	}
	n := float64(len(adj))
	mean := sum / n
	std := math.Sqrt(math.Max(0, sumSq/n-mean*mean))
	highDegree := mean + std

	// Broad collectors are high-degree regions whose neighbors are mostly
	// other multi-embassy regions, rather than a single star of minor/storage
	// regions. Star-shaped ideological hubs stay traversable and are damped by
	// the edge-degree weighting instead.
	isBroadCollector := func(region string) bool {
		if _, ok := seeds[region]; ok {
			return false
		}
		if _, ok := good[region]; ok {
			return false
		}
		if float64(degree[region]) < highDegree || degree[region] == 0 {
			return false
		}
		leaves := 0
		for neighbor := range adj[region] {
			if degree[neighbor] <= 2 {
				leaves++
			}
		}
		return float64(leaves)/float64(degree[region]) < 0.5
	}

	allowed := func(region string) bool {
		return !isBroadCollector(region)
	}

	start := ""
	for region := range seeds {
		if _, ok := adj[region]; ok {
			start = region
			break
		}
	}
	if start == "" {
		return nil
	}
	component := make(map[string]struct{})
	queue := []string{start}
	component[start] = struct{}{}
	for len(queue) > 0 {
		region := queue[0]
		queue = queue[1:]
		for next := range adj[region] {
			if !allowed(next) {
				continue
			}
			if _, seen := component[next]; seen {
				continue
			}
			component[next] = struct{}{}
			queue = append(queue, next)
		}
	}

	fixed := make(map[string]float64)
	for region := range seeds {
		if _, ok := component[region]; ok {
			fixed[region] = 1
		}
	}
	goodInComponent := 0
	for region := range good {
		if _, ok := component[region]; ok {
			if _, isSeed := seeds[region]; isSeed {
				continue
			}
			fixed[region] = 0
			goodInComponent++
		}
	}
	if goodInComponent == 0 {
		logger.Warn("no reference regions in component; using seed regions only")
		return seeds
	}

	unknown := make([]string, 0, len(component))
	unknownIndex := make(map[string]int)
	for region := range component {
		if _, ok := fixed[region]; ok {
			continue
		}
		unknownIndex[region] = len(unknown)
		unknown = append(unknown, region)
	}

	edges := make([][]graphEdge, len(unknown))
	diag := make([]float64, len(unknown))
	rhs := make([]float64, len(unknown))
	for i, region := range unknown {
		du := degree[region]
		for other := range adj[region] {
			if _, ok := component[other]; !ok {
				continue
			}
			w := 1.0 / math.Sqrt(float64(du*degree[other]))
			diag[i] += w
			if value, ok := fixed[other]; ok {
				rhs[i] += w * value
			} else if j, ok := unknownIndex[other]; ok {
				edges[i] = append(edges[i], graphEdge{to: j, w: w})
			}
		}
	}

	values := solveHarmonic(diag, edges, rhs)
	derived := make(map[string]struct{})
	for region := range seeds {
		if _, ok := component[region]; ok {
			derived[region] = struct{}{}
		}
	}
	for i, region := range unknown {
		seedNeighbor := false
		for neighbor := range adj[region] {
			if _, ok := seeds[neighbor]; ok {
				seedNeighbor = true
				break
			}
		}
		if values[i] >= 0.5 || (seedNeighbor && values[i] >= 0.35) {
			derived[region] = struct{}{}
		}
	}

	// Keep only the part connected to the seed regions.
	reachable := make(map[string]struct{})
	queue = queue[:0]
	for region := range derived {
		if _, ok := seeds[region]; ok {
			reachable[region] = struct{}{}
			queue = append(queue, region)
		}
	}
	for len(queue) > 0 {
		region := queue[0]
		queue = queue[1:]
		for next := range adj[region] {
			if _, ok := derived[next]; !ok {
				continue
			}
			if _, seen := reachable[next]; seen {
				continue
			}
			reachable[next] = struct{}{}
			queue = append(queue, next)
		}
	}
	for region := range derived {
		if _, ok := reachable[region]; !ok {
			logger.Warn("region entry excluded", "region", region, "reason", "disconnected_from_seed")
		}
	}
	return reachable
}

type graphEdge struct {
	to int
	w  float64
}

func solveHarmonic(diag []float64, edges [][]graphEdge, rhs []float64) []float64 {
	n := len(diag)
	x := make([]float64, n)
	if n == 0 {
		return x
	}
	matvec := func(in, out []float64) {
		for i := 0; i < n; i++ {
			value := diag[i] * in[i]
			for _, e := range edges[i] {
				value -= e.w * in[e.to]
			}
			out[i] = value
		}
	}
	r := make([]float64, n)
	copy(r, rhs)
	p := make([]float64, n)
	copy(p, r)
	ap := make([]float64, n)
	rsOld := dot(r, r)
	for iter := 0; iter < 2000; iter++ {
		if math.Sqrt(rsOld) < 1e-8 {
			break
		}
		matvec(p, ap)
		denom := dot(p, ap)
		if denom == 0 {
			break
		}
		alpha := rsOld / denom
		for i := 0; i < n; i++ {
			x[i] += alpha * p[i]
			r[i] -= alpha * ap[i]
		}
		rsNew := dot(r, r)
		if math.Sqrt(rsNew) < 1e-8 {
			break
		}
		beta := rsNew / rsOld
		for i := 0; i < n; i++ {
			p[i] = r[i] + beta*p[i]
		}
		rsOld = rsNew
	}
	for i := 0; i < n; i++ {
		if x[i] < 0 {
			x[i] = 0
		} else if x[i] > 1 {
			x[i] = 1
		}
	}
	return x
}

func dot(a, b []float64) float64 {
	sum := 0.0
	for i := range a {
		sum += a[i] * b[i]
	}
	return sum
}

type regionProfile struct {
	seen   map[string]struct{}
	active int
	marked int
}

func (p *regionProfile) add(nation string, membership *regionMembership, target, allow map[string]struct{}) {
	if nation == "" {
		return
	}
	if _, ok := p.seen[nation]; ok {
		return
	}
	p.seen[nation] = struct{}{}

	region, ok := membership.regionOf[nation]
	if !ok {
		return
	}
	p.active++
	if _, inTarget := target[region]; inTarget {
		if _, inAllow := allow[region]; !inAllow {
			p.marked++
		}
	}
}

func (c *Config) applyRegionFilter(
	ctx context.Context,
	records []puppetRecord,
	identifications map[string]*identificationList,
	logger *slog.Logger,
) ([]puppetRecord, error) {
	seeds := loadEnvRegionSet(envRegionSetA)
	good := loadEnvRegionSet(envRegionSetB)
	membership, err := c.loadRegionMembership(ctx)
	if err != nil {
		return nil, fmt.Errorf("load region snapshot: %w", err)
	}
	if membership == nil {
		return records, nil
	}

	logger.Info("region snapshot loaded",
		"regions", membership.regionCount,
		"nations", len(membership.regionOf),
		"ambiguous", membership.ambiguous,
	)
	if len(seeds) == 0 {
		return records, nil
	}
	for region := range good {
		if _, overlap := seeds[region]; overlap {
			delete(seeds, region)
			logger.Warn("region entry excluded", "region", region, "reason", "overlap")
		}
	}
	seeds = membership.coherentSeeds(seeds, logger)
	if len(seeds) == 0 {
		return records, nil
	}
	target := membership.deriveTargets(seeds, good, logger)
	if len(target) == 0 {
		return records, nil
	}
	logger.Info("region set resolved", "seeds", len(seeds), "targets", len(target))

	profiles := make(map[string]*regionProfile)
	for _, record := range records {
		profile := profiles[record.Master]
		if profile == nil {
			profile = &regionProfile{seen: make(map[string]struct{})}
			profiles[record.Master] = profile
		}
		profile.add(record.Master, membership, target, good)
		profile.add(record.Puppet, membership, target, good)
	}

	sleepers := make(map[string]struct{})
	for master, profile := range profiles {
		if profile.marked > 0 && profile.marked*3 <= profile.active {
			sleepers[master] = struct{}{}
		}
	}

	kept := records[:0]
	excluded := 0
	for _, record := range records {
		if _, ok := sleepers[record.Master]; ok {
			region := membership.regionOf[record.Puppet]
			if _, inTarget := target[region]; inTarget {
				if _, inAllow := good[region]; !inAllow {
					logger.Info("region filter removed record",
						"master", record.Master,
						"puppet", record.Puppet,
						"region", region,
					)
					delete(identifications, record.Puppet)
					excluded++
					continue
				}
			}
		}
		kept = append(kept, record)
	}
	if excluded > 0 {
		logger.Info("region filter removed records", "count", excluded)
	}
	return kept, nil
}
