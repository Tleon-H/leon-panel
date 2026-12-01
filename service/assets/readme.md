# Embedded Backend Assets

Runtime assets in this directory (`conf.example.ini`, `version`, and `lang/*.ini`) are embedded directly into the Go binary via Go's standard library `embed` package (`//go:embed` in `embed.go`).

No external code-generation tools (such as `go-bindata` or `go-bindata-assetfs`) are required. After modifying any file in this directory, simply rebuild or run `go test ./...` under `service/`.
