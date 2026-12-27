package main

import (
	"bufio"
	"bytes"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
	"testing"
	"time"
)

// The test binary doubles as the program itself.
func TestMain(m *testing.M) {
	if os.Getenv("VELA_TEST_RUN") != "" {
		main()
		return
	}
	os.Exit(m.Run())
}

func TestRunsWithoutAFolderToSaveIn(t *testing.T) {
	if os.Getuid() == 0 {
		t.Skip("root may write anywhere")
	}
	dir := t.TempDir()
	os.Chmod(dir, 0o500)
	defer os.Chmod(dir, 0o700)
	cmd := exec.Command(os.Args[0], "--port", "0", "--data", filepath.Join(dir, "vela"))
	cmd.Env = append(os.Environ(), "VELA_TEST_RUN=1")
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
