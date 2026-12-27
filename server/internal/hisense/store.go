package hisense

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"time"
)

const (
	pairingFile = "hisense-pairing.json"
	seenFile    = "hisense-seen.json"
)

// pairing is what one successful pairing leaves behind. It is a secret.
type pairing struct {
	ClientID    string `json:"clientId"`
	User        string `json:"user"`
	Access      string `json:"access"`
	Refresh     string `json:"refresh"`
	Issued      int64  `json:"issued"` // unix, this machine's clock
	AccessDays  int    `json:"accessDays"`
	RefreshDays int    `json:"refreshDays"`
	CertSHA256  string `json:"certSha256"` // the set's own certificate, pinned at pairing
}

// String keeps tokens out of any log line that prints a pairing by accident.
func (pairing) String() string   { return "pairing(secret)" }
func (pairing) GoString() string { return "pairing(secret)" }

// renewDue: tokens are renewed at half their life, so one bad evening is harmless.
func (p pairing) renewDue(now time.Time) bool {
	half := time.Duration(p.AccessDays) * 24 * time.Hour / 2
	return !now.Before(time.Unix(p.Issued, 0).Add(half))
}

// seen remembers which renderer was ours, to find it again under a new address.
type seen struct {
	Host string `json:"host"`
	UDN  string `json:"udn"`
}

func loadPairing(dir string) (pairing, error) {
	var p pairing
	if err := loadJSON(filepath.Join(dir, pairingFile), &p); err != nil {
		return p, err
	}
	if p.ClientID == "" || p.User == "" || p.Access == "" || p.CertSHA256 == "" {
		return p, errors.New("hisense: the pairing file is incomplete; pair again")
	}
	return p, nil
}

// pinnedCert is the certificate our set must show, or "" if nothing was paired.
func pinnedCert(dir string) string {
	var p pairing
	loadJSON(filepath.Join(dir, pairingFile), &p)
	return p.CertSHA256
}

func loadJSON(path string, v any) error {
	b, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	if err := json.Unmarshal(b, v); err != nil {
		// The decoder's own message could quote the content.
		return fmt.Errorf("hisense: %s is not valid JSON", filepath.Base(path))
	}
	return nil
}

// saveJSON replaces the file in one step and keeps it readable by its owner only.
func saveJSON(dir, name string, v any) error {
	if dir == "" {
		return errors.New("hisense: no folder to keep files in")
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	b, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	f, err := os.CreateTemp(dir, name+".*") // created 0600
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if _, err = f.Write(append(b, '\n')); err == nil {
		err = f.Sync()
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return err
	}
	return os.Rename(f.Name(), filepath.Join(dir, name))
}

// stamp identifies a version of a file, so a new pairing or certificate is noticed.
func stamp(paths ...string) string {
	s := ""
	for _, p := range paths {
		fi, err := os.Stat(p)
		if errors.Is(err, fs.ErrNotExist) || err != nil {
			s += "-;"
			continue
		}
		s += fmt.Sprintf("%d/%d;", fi.ModTime().UnixNano(), fi.Size())
	}
	return s
}
