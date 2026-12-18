// Only emit fixed field checks. Never print errors, identifiers or values.
package main

import (
	"fmt"
	"io"
	"log"
	"os"

	"leon-panel/lib/komari"
)

func main() {
	log.SetOutput(io.Discard)
	client := komari.New(os.Getenv("KOMARI_BASE_URL"))
	if client == nil {
		fmt.Println("FAIL configuration")
		os.Exit(1)
	}
	result := client.Overview()
	if result.Unavailable {
		fmt.Println("FAIL RPC")
		os.Exit(1)
	}
	fmt.Println("PASS getNodes getNodesLatestStatus")
	for _, n := range result.Nodes {
		if n.Name != "" && n.Reported != nil && n.Online != nil && n.CPU != nil && n.Memory != nil && n.Disk != nil {
			fmt.Println("PASS uuid/client name time online cpu ram disk")
			return
		}
	}
	fmt.Println("UNVERIFIED fresh report fields")
	os.Exit(2)
}
