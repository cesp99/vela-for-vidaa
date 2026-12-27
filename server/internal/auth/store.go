package auth

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"syscall"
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

// Holds says whether this folder has a password in it. A file that cannot be
// read or understood counts: there is something to erase.
func Holds(dir string) bool {
	s, err := load(dir)
	return err != nil || s.Password != nil
}

// tighten closes our folder to other users, in case something else made it
// first. A folder with others in it besides our own "tv" is shared with more
// than Vela, such as a home or /tmp, and closing that could break the machine;
// the files in it are private by themselves.
func tighten(dir string) error {
	i, err := os.Stat(dir)
	if err != nil || !i.IsDir() || i.Mode().Perm()&0o077 == 0 || i.Mode()&os.ModeSticky != 0 {
		return nil // what is wrong with the folder is said when saving fails
	}
	if s, ok := i.Sys().(*syscall.Stat_t); !ok || int(s.Uid) != os.Geteuid() {
		return nil
	}
	in, err := os.ReadDir(dir)
	if err != nil || slices.ContainsFunc(in, func(e fs.DirEntry) bool { return e.IsDir() && e.Name() != "tv" }) {
		return nil
	}
	return os.Chmod(dir, 0o700)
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
