package auth

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"time"
)

type password struct {
	Salt []byte `json:"salt"`
	Iter int    `json:"iter"`
	Hash []byte `json:"hash"`
}

type session struct {
	ID   string `json:"id"`
	Hash []byte `json:"hash"` // SHA-256 of the cookie, never the cookie
	Name string `json:"name"`
	Made int64  `json:"made"`
	Seen int64  `json:"seen"`

	// Only for this run: see clock.go.
	timed bool
	used  time.Duration // on the steady clock
	filed int64         // Seen as the file had it
}

type state struct {
	Password *password  `json:"password"`
	Sessions []*session `json:"sessions"`
}

const stateFile = "state.json"

// errDamaged is a file that is there but makes no sense.
var errDamaged = errors.New("state file is damaged")

func load(dir string) (state, error) {
	var s state
	b, err := os.ReadFile(filepath.Join(dir, stateFile))
	if errors.Is(err, fs.ErrNotExist) {
		return s, nil
	}
	if err != nil {
		return s, err
	}
	if err := json.Unmarshal(b, &s); err != nil {
		return state{}, fmt.Errorf("%w: %v", errDamaged, err)
	}
	if p := s.Password; p != nil && (len(p.Salt) < saltLen || len(p.Hash) != hashLen || p.Iter < minIter || p.Iter > maxIter) {
		return state{}, errDamaged
	}
	for _, x := range s.Sessions {
		if x == nil || x.ID == "" || len(x.Hash) != hashLen {
			return state{}, errDamaged
		}
	}
	return s, nil
}

// probe finds out whether saving will work before anything depends on it.
func probe(dir string) error {
	f, err := os.CreateTemp(dir, "probe.*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	defer f.Close()
	_, err = f.WriteString("x")
	return err
}

// erase removes the file, which means the same as a state without a password.
func erase(dir string) error {
	if err := os.Remove(filepath.Join(dir, stateFile)); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	syncDir(dir)
	return nil
}

// write replaces the file in one step, so a power cut leaves the old or the
// new one and never half of either.
func write(dir string, b []byte) error {
	f, err := os.CreateTemp(dir, stateFile+".*") // created 0600
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(b)
	if err == nil {
		err = f.Sync()
	}
	if e := f.Close(); err == nil {
		err = e
	}
	if err != nil {
		return err
	}
	if err := os.Rename(f.Name(), filepath.Join(dir, stateFile)); err != nil {
		return err
	}
	syncDir(dir)
	return nil
}

// syncDir makes a rename or removal itself durable; not every filesystem can.
func syncDir(dir string) {
	if d, err := os.Open(dir); err == nil {
		d.Sync()
		d.Close()
	}
}
