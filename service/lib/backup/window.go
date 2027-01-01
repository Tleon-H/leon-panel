package backup

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"leon-panel/lib/restoreguard"

	"github.com/mattn/go-sqlite3"
)

// Window extends restore exclusion through the caller's cache invalidation.
// A standalone Restore owns its own window. Use a new one per request.
type Window struct {
	resume func()
	unlock func()
	conn   *sql.Conn
}

func (w *Window) Close() {
	if w.conn != nil {
		discard(w.conn)
		w.conn = nil
	}
	if w.unlock != nil {
		w.unlock()
		w.unlock = nil
	}
	if w.resume != nil {
		w.resume()
		w.resume = nil
	}
}

// Never return a connection in SQLite EXCLUSIVE locking mode to the pool.
func discard(conn *sql.Conn) {
	_ = conn.Raw(func(any) error { return driver.ErrBadConn })
	_ = conn.Close()
}

func (w *Window) enter(ctx context.Context, dbPath, conf, uploads, custom string) error {
	var err error
	w.resume, err = restoreguard.Drain(ctx)
	if err != nil {
		return err
	}
	w.unlock, err = restoreguard.Exclusive(restoreguard.Parent(conf), restoreguard.Parent(dbPath), restoreguard.Parent(uploads), restoreguard.Parent(custom))
	return err
}

func readOnlyDSN(path string) string {
	return (&url.URL{Scheme: "file", Path: filepath.ToSlash(path), RawQuery: "mode=ro"}).String()
}

func pageSize(ctx context.Context, source string) (int, error) {
	db, err := sql.Open("sqlite3", readOnlyDSN(source))
	if err != nil {
		return 0, ErrSnapshot
	}
	defer db.Close()
	var size int
	if err := db.QueryRowContext(ctx, "PRAGMA page_size").Scan(&size); err != nil || size <= 0 {
		return 0, ErrSnapshot
	}
	return size, nil
}

type queryer interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}

func checkDestination(ctx context.Context, db queryer, path string, sourceSize int) error {
	var actual, mode string
	var size int
	if db.QueryRowContext(ctx, "SELECT file FROM pragma_database_list WHERE name='main'").Scan(&actual) != nil ||
		db.QueryRowContext(ctx, "PRAGMA journal_mode").Scan(&mode) != nil ||
		db.QueryRowContext(ctx, "PRAGMA page_size").Scan(&size) != nil {
		return ErrSnapshot
	}
	live, err := os.Stat(actual)
	if err != nil {
		return restoreguard.ErrStorage
	}
	expected, err := os.Stat(path)
	if err != nil || !os.SameFile(live, expected) || !expected.Mode().IsRegular() {
		return restoreguard.ErrStorage
	}
	switch strings.ToLower(mode) {
	case "wal":
		if size != sourceSize {
			return ErrPageSize
		}
	case "delete", "truncate", "persist":
	default:
		return restoreguard.ErrStorage
	}
	return nil
}

// Close only idle handles after the HTTP drain. In WAL mode even an idle
// reader can retain a shared-memory lock. Do not change pool limits, wait on
// an unbounded checkout, or put an exclusive connection back into service.
func (w *Window) lockDatabase(ctx context.Context, db *sql.DB, path string, sourceSize int) error {
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	stats := db.Stats()
	if stats.InUse != 0 {
		return restoreguard.ErrBusy
	}
	for range stats.Idle {
		conn, err := db.Conn(ctx)
		if err != nil {
			return restoreguard.ErrBusy
		}
		discard(conn)
	}
	conn, err := db.Conn(ctx)
	if err != nil {
		return restoreguard.ErrBusy
	}
	w.conn = conn
	var mode string
	if _, err := conn.ExecContext(ctx, "PRAGMA busy_timeout = 500"); err != nil {
		return ErrSnapshot
	}
	if err := conn.QueryRowContext(ctx, "PRAGMA locking_mode=EXCLUSIVE").Scan(&mode); err != nil || !strings.EqualFold(mode, "exclusive") {
		return restoreguard.ErrStorage
	}
	// The backup API needs an idle destination (no open transaction).
	// EXCLUSIVE locking_mode retains SQLite's file locks *after* COMMIT.
	if _, err := conn.ExecContext(ctx, "BEGIN EXCLUSIVE; COMMIT"); err != nil {
		return restoreguard.ErrBusy
	}
	if err := checkDestination(ctx, conn, path, sourceSize); err != nil {
		return err
	}
	// Check the actual VFS behavior as well. If another independent SQLite
	// reader can still access main, no live file replacement is allowed.
	probe, err := sql.Open("sqlite3", readOnlyDSN(path)+"&_busy_timeout=0")
	if err != nil {
		return restoreguard.ErrStorage
	}
	defer probe.Close()
	var schema int
	err = probe.QueryRowContext(ctx, "PRAGMA schema_version").Scan(&schema)
	if !locked(err) {
		return restoreguard.ErrStorage
	}
	return nil
}

func locked(err error) bool {
	var e sqlite3.Error
	return errors.As(err, &e) && (e.Code == sqlite3.ErrBusy || e.Code == sqlite3.ErrLocked)
}
