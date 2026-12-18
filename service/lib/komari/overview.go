package komari

import (
	"encoding/json"
	"math"
	"sort"
	"time"
)

type node struct {
	UUID      string `json:"uuid"`
	Name      string `json:"name"`
	Hidden    bool   `json:"hidden"`
	Expires   string `json:"expired_at"`
	AutoRenew bool   `json:"auto_renewal"`
}

type report struct {
	Client    string          `json:"client"`
	Time      string          `json:"time"`
	Online    json.RawMessage `json:"online"`
	CPU       *float64        `json:"cpu"`
	RAM       *float64        `json:"ram"`
	RAMTotal  float64         `json:"ram_total"`
	Disk      *float64        `json:"disk"`
	DiskTotal float64         `json:"disk_total"`
	Load      *float64        `json:"load"`
	In        *float64        `json:"net_in"`
	Out       *float64        `json:"net_out"`
}

// Overview is the complete allowlist of data exposed to Panel admins.
type Overview struct {
	URL         string     `json:"url"`
	Updated     *time.Time `json:"updated"`
	Unavailable bool       `json:"unavailable"`
	Nodes       []Node     `json:"nodes"`
}

type Node struct {
	Name      string     `json:"name"`
	Online    *bool      `json:"online"`
	Reported  *time.Time `json:"reported"`
	CPU       *float64   `json:"cpu"`
	Memory    *float64   `json:"memory"`
	Disk      *float64   `json:"disk"`
	Load      *float64   `json:"load"`
	In        *float64   `json:"in"`
	Out       *float64   `json:"out"`
	Expires   *time.Time `json:"expires"`
	Expiry    string     `json:"expiry"`
	AutoRenew bool       `json:"autoRenew"`
}

func timestamp(value string) *time.Time {
	t, err := time.Parse(time.RFC3339, value)
	if err != nil || t.Year() <= 1 {
		return nil
	}
	return &t
}

func percent(used *float64, total float64) *float64 {
	if used == nil || *used < 0 || total <= 0 || *used > total {
		return nil
	}
	p := math.Round(*used/total*1000) / 10
	return &p
}

func merge(origin string, nodes map[string]node, reports map[string]report, updated *time.Time, now time.Time) Overview {
	result := Overview{URL: origin, Updated: updated, Unavailable: nodes == nil || reports == nil, Nodes: []Node{}}
	for key, info := range nodes {
		if info.Hidden || info.UUID == "" || info.UUID != key {
			continue
		}
		n := Node{Name: info.Name, Expires: timestamp(info.Expires), AutoRenew: info.AutoRenew}
		if n.Expires != nil {
			remaining := n.Expires.Sub(now)
			switch {
			case remaining <= 0:
				n.Expiry = "expired"
			case remaining <= 7*24*time.Hour && !info.AutoRenew:
				n.Expiry = "soon"
			}
		}
		if r, ok := reports[info.UUID]; ok && r.Client == info.UUID {
			n.Reported = timestamp(r.Time)
			if n.Reported != nil && now.Sub(*n.Reported) <= 2*time.Minute && n.Reported.Sub(now) <= 30*time.Second {
				if string(r.Online) == "true" || string(r.Online) == "false" {
					online := string(r.Online) == "true"
					n.Online = &online
				}
				n.CPU = percent(r.CPU, 100)
				n.Memory = percent(r.RAM, r.RAMTotal)
				n.Disk = percent(r.Disk, r.DiskTotal)
				n.Load, n.In, n.Out = r.Load, r.In, r.Out
			}
		}
		result.Nodes = append(result.Nodes, n)
	}
	sort.Slice(result.Nodes, func(i, j int) bool {
		a, b := result.Nodes[i], result.Nodes[j]
		if priority(a) != priority(b) {
			return priority(a) < priority(b)
		}
		return a.Name < b.Name
	})
	return result
}

func priority(n Node) int {
	switch {
	case n.Online != nil && !*n.Online:
		return 0
	case n.Expiry == "expired":
		return 1
	case n.Online == nil:
		return 2
	case n.Expiry == "soon":
		return 3
	default:
		return 4
	}
}
