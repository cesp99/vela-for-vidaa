package main

import (
	"bufio"
	"bytes"
	"io"
	"log"
	"net/http"
	"net/netip"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
	"testing"
	"time"

	"vela/internal/auth"
)

// The test binary doubles as the program itself.
func TestMain(m *testing.M) {
	if os.Getenv("VELA_TEST_RUN") != "" {
		main()
		return
	}
	os.Exit(m.Run())
}

func vela(args ...string) *exec.Cmd {
	cmd := exec.Command(os.Args[0], args...)
	cmd.Env = append(os.Environ(), "VELA_TEST_RUN=1")
	return cmd
}

func TestReset(t *testing.T) {
	missing := filepath.Join(t.TempDir(), "vela")
	for _, dir := range []string{missing, t.TempDir()} {
		out, err := vela("reset", "--data", dir).CombinedOutput()
		if err == nil || !strings.Contains(string(out), dir) || !strings.Contains(string(out), "nothing to reset") || !strings.Contains(string(out), "--data") {
			t.Errorf("%v: %s", err, out)
		}
	}
	if _, err := os.Stat(missing); err == nil {
		t.Error("made the folder it was only asked about")
	}

	dir := t.TempDir()
	a := auth.Open(auth.Options{Dir: dir, HashTime: time.Millisecond, Log: log.New(io.Discard, "", 0)})
	code, _ := a.Code()
	if _, err := a.Setup(netip.MustParseAddr("192.168.1.50"), code, "quiet harbour", ""); err != nil {
		t.Fatal(err)
	}
	if out, err := vela("reset", "--data", dir).CombinedOutput(); err != nil || !strings.Contains(string(out), "Password erased") || auth.Holds(dir) {
		t.Fatalf("%v: %s", err, out)
	}
	if out, err := vela("reset", "--data", dir).CombinedOutput(); err == nil {
		t.Fatalf("erased it twice: %s", out)
	}
	// Something that cannot be read is erased as well.
	os.WriteFile(filepath.Join(dir, "state.json"), []byte("{"), 0o600)
	if out, err := vela("reset", "--data", dir).CombinedOutput(); err != nil || auth.Holds(dir) {
		t.Fatalf("%v: %s", err, out)
	}
}

func TestRunsWithoutAFolderToSaveIn(t *testing.T) {
	if os.Getuid() == 0 {
		t.Skip("root may write anywhere")
	}
	dir := t.TempDir()
	os.Chmod(dir, 0o500)
	defer os.Chmod(dir, 0o700)
	cmd := vela("--port", "0", "--data", filepath.Join(dir, "vela"))
	var said bytes.Buffer
	cmd.Stderr = &said
	out, _ := cmd.StdoutPipe()
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer cmd.Process.Kill()
	url := ""
	for s := bufio.NewScanner(out); url == "" && s.Scan(); {
		url = regexp.MustCompile(`http://localhost:\d+`).FindString(s.Text())
	}
	c := http.Client{Timeout: 5 * time.Second}
	res, err := c.Get(url + "/remote")
	if err != nil {
		t.Fatal(err, said.String())
	}
	res.Body.Close()
	cmd.Process.Signal(syscall.SIGTERM)
	if err := cmd.Wait(); err != nil || res.StatusCode != 200 {
		t.Fatal(err, res.Status)
	}
	if n := strings.Count(said.String(), "\n"); n != 1 || !strings.Contains(said.String(), "without saving") {
		t.Fatalf("%q", said.String())
	}
}
