package initialize

import (
	"flag"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestGenerateConfigFilesSuccessAndErrorPropagation(t *testing.T) {
	t.Run("writes non-empty conf.ini and conf.example.ini", func(t *testing.T) {
		confDir := filepath.Join(t.TempDir(), "conf")
		if err := generateConfigFiles(confDir); err != nil {
			t.Fatalf("generateConfigFiles(%q) failed: %v", confDir, err)
		}

		for _, name := range []string{"conf.example.ini", "conf.ini"} {
			raw, err := os.ReadFile(filepath.Join(confDir, name))
			if err != nil {
				t.Fatalf("read %s failed: %v", name, err)
			}
			if len(raw) == 0 || !strings.Contains(string(raw), "[base]") {
				t.Fatalf("%s content unexpected (len=%d): %q", name, len(raw), string(raw))
			}
		}
	})

	t.Run("propagates error when target directory is blocked by regular file", func(t *testing.T) {
		blocked := filepath.Join(t.TempDir(), "conf")
		if err := os.WriteFile(blocked, []byte("not-a-directory"), 0644); err != nil {
			t.Fatalf("seed blocking file failed: %v", err)
		}
		if err := generateConfigFiles(blocked); err == nil {
			t.Fatalf("expected error when conf path is a regular file, got nil")
		}
	})
}

func TestCommandRunConfigFlagSubprocessExitCodes(t *testing.T) {
	if os.Getenv("LEON_TEST_CONFIG_FLAG_HELPER") == "1" {
		flag.CommandLine = flag.NewFlagSet(os.Args[0], flag.ExitOnError)
		os.Args = []string{os.Args[0], "-config"}
		CommandRun()
		return
	}

	t.Run("exits 0 and writes config files on writable workspace", func(t *testing.T) {
		workDir := t.TempDir()
		cmd := exec.Command(os.Args[0], "-test.run=^TestCommandRunConfigFlagSubprocessExitCodes$")
		cmd.Dir = workDir
		cmd.Env = append(os.Environ(), "LEON_TEST_CONFIG_FLAG_HELPER=1")
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("-config helper failed unexpectedly: %v\n%s", err, string(out))
		}
		for _, rel := range []string{filepath.Join("conf", "conf.example.ini"), filepath.Join("conf", "conf.ini")} {
			raw, err := os.ReadFile(filepath.Join(workDir, rel))
			if err != nil {
				t.Fatalf("expected %s to exist: %v", rel, err)
			}
			if len(raw) == 0 || !strings.Contains(string(raw), "[base]") {
				t.Fatalf("unexpected %s contents: %q", rel, string(raw))
			}
		}
	})

	t.Run("exits non-zero when conf directory cannot be created or written", func(t *testing.T) {
		workDir := t.TempDir()
		if err := os.WriteFile(filepath.Join(workDir, "conf"), []byte("blocker"), 0644); err != nil {
			t.Fatalf("create conf blocker file failed: %v", err)
		}
		cmd := exec.Command(os.Args[0], "-test.run=^TestCommandRunConfigFlagSubprocessExitCodes$")
		cmd.Dir = workDir
		cmd.Env = append(os.Environ(), "LEON_TEST_CONFIG_FLAG_HELPER=1")
		out, err := cmd.CombinedOutput()
		if err == nil {
			t.Fatalf("expected non-zero exit when conf path is unwritable, got exit 0:\n%s", string(out))
		}
		if !strings.Contains(string(out), "Failed to generate configuration file") {
			t.Fatalf("expected stderr failure message, got:\n%s", string(out))
		}
	})
}
