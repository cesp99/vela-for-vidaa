// Vela's server: one program that gives the TV its home screen, gives phones
// the remote, and carries messages between them. See docs/REMOTE.md.
package main

import (
	"bufio"
	"context"
	"errors"
	"flag"
	"fmt"
	"io/fs"
	"log"
	"net"
	"net/netip"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"vela/internal/auth"
	"vela/internal/hisense"
	"vela/internal/hub"
	"vela/internal/lan"
	"vela/internal/tv"
	"vela/internal/web"
)

type options struct {
	port                  int
	data, name, web       string
	tvHost, tvCert, tvKey string
	launcherApp           string
	screens               []netip.Addr
}

func main() {
	if err := run(os.Args[1:]); err != nil && !errors.Is(err, flag.ErrHelp) {
		fmt.Fprintln(os.Stderr, "vela:", err)
		os.Exit(1)
	}
}

func run(args []string) error {
	command := ""
	if len(args) > 0 && !strings.HasPrefix(args[0], "-") {
		command, args = args[0], args[1:]
	}
	o, rest, err := parse(args)
	if err != nil {
		return err
	}
	want := 0
	if command == "pair-tv" {
		want = 1
	}
	if len(rest) != want {
		return errors.New("usage: vela [flags], vela pair-tv <ip>, vela reset")
	}
	if o.data == "" {
		return errors.New("no home folder here, so say where to keep the password: --data <folder>")
	}
	switch command {
	case "":
		return serve(o)
	case "pair-tv":
		return pairTV(o, rest[0])
	case "reset":
		return reset(o)
	}
	return fmt.Errorf("unknown command %q", command)
}

func parse(args []string) (o options, rest []string, err error) {
	if dir, err := os.UserConfigDir(); err == nil {
		o.data = filepath.Join(dir, "vela")
	}
	f := flag.NewFlagSet("vela", flag.ContinueOnError)
	f.Usage = func() {
		fmt.Fprint(f.Output(), "vela [flags]        serve the TV and the phone remote\nvela pair-tv <ip>   pair with the television, once\nvela reset          erase the password and sign every phone out\n\n")
		f.PrintDefaults()
	}
	f.IntVar(&o.port, "port", 8352, "port to listen on")
	f.StringVar(&o.data, "data", o.data, "folder for the password and signed-in phones")
	f.StringVar(&o.name, "name", "Living room", "the TV's name, shown on the phone")
	f.StringVar(&o.web, "web", "", "serve the pages from this folder instead of the built-in copy")
	f.StringVar(&o.tvHost, "tv-host", "", "address of the television to control")
	f.StringVar(&o.tvCert, "tv-cert", "", "client certificate for the television (PEM)")
	f.StringVar(&o.tvKey, "tv-key", "", "its private key (PEM)")
	f.StringVar(&o.launcherApp, "launcher-app", "", "VIDAA app Id or name of our own app to open and keep foreground as the TV's launcher (empty: leave the set's home screen alone)")
	f.Func("screen", "address of a TV that shows the launcher from here; can be repeated", func(s string) error {
		a, err := netip.ParseAddr(s)
		if err == nil {
			o.screens = append(o.screens, a.Unmap())
		}
		return err
	})
	// The flag package stops at the first plain word; "pair-tv <ip> --data x" should work too.
	for {
		if err := f.Parse(args); err != nil {
			return o, nil, err
		}
		if f.NArg() == 0 {
			return o, rest, nil
		}
		rest = append(rest, f.Arg(0))
		args = f.Args()[1:]
	}
}

func serve(o options) error {
	logger := log.New(os.Stderr, "", log.LstdFlags)
	// "vela reset" sends this to whoever holds the lock, so listen before taking it.
	resets := make(chan os.Signal, 1)
	signal.Notify(resets, syscall.SIGUSR1)
	unlock, _, err := lock(o.data)
	if errors.Is(err, errInUse) {
		return err
	} else if err != nil {
		unlock = func() {} // a folder nothing can be written to: auth says so
	}
	defer unlock()
	l, err := net.Listen("tcp", ":"+strconv.Itoa(o.port))
	if err != nil {
		return err
	}
	defer l.Close()
	port := l.Addr().(*net.TCPAddr).Port

	a := auth.Open(auth.Options{Dir: o.data, Log: logger})
	defer a.Close()

	var driver tv.Driver = tv.None{}
	if o.tvHost != "" {
		cfg, _ := tvConfig(o, o.tvHost, logger) // without the folder it still runs, unpaired
		d, err := hisense.Open(cfg)
		if err != nil {
			return err
		}
		driver = d
	}
	defer closeSoon(driver)

	url := func() string {
		if ip := lan.Address(); ip.IsValid() {
			return fmt.Sprintf("http://%s:%d", ip, port)
		}
		return ""
	}
	h := hub.New(hub.Options{Name: o.name, Auth: a, Driver: driver, URL: url, Log: logger})
	var files fs.FS = pages()
	if o.web != "" {
		files = os.DirFS(o.web)
	}
	s := web.New(web.Options{Name: o.name, Screens: o.screens, Pages: files, Auth: a, Hub: h, Log: logger})

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if u := url(); u != "" {
		fmt.Printf("On a phone:       %s\n", u)
	} else {
		fmt.Println("On a phone:       no network yet, still looking")
	}
	fmt.Printf("On this machine:  http://localhost:%d (launcher), http://localhost:%d/remote\n", port, port)

	go h.Run(ctx)
	failed := make(chan error, 1)
	go func() { failed <- s.Serve(l) }()
	for {
		select {
		case <-resets:
			h.Reset()
		case err := <-failed:
			return err
		case <-ctx.Done():
			end, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			defer cancel()
			gone := make(chan struct{})
			go func() { h.Close(); close(gone) }()
			s.Shutdown(end)
			select {
			case <-gone:
			case <-end.Done():
			}
			return nil
		}
	}
}

// closeSoon does not let a television that hangs keep the program alive.
func closeSoon(d tv.Driver) {
	done := make(chan struct{})
	go func() { d.Close(); close(done) }()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
	}
}

func tvConfig(o options, host string, l *log.Logger) (hisense.Config, error) {
	dir := filepath.Join(o.data, "tv")
	return hisense.Config{Host: host, Dir: dir, Cert: o.tvCert, Key: o.tvKey, LauncherApp: o.launcherApp, Log: l}, os.MkdirAll(dir, 0o700)
}

func pairTV(o options, host string) error {
	cfg, err := tvConfig(o, host, log.New(os.Stderr, "", 0))
	if err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	in := bufio.NewReader(os.Stdin)
	pin := func() (string, error) {
		for {
			fmt.Print("Four digits shown on the television: ")
			type answer struct {
				line string
				err  error
			}
			got := make(chan answer, 1)
			go func() { s, err := in.ReadString('\n'); got <- answer{s, err} }()
			select {
			case <-ctx.Done():
				return "", ctx.Err()
			case a := <-got:
				s := strings.TrimSpace(a.line)
				if len(s) == 4 && strings.Trim(s, "0123456789") == "" {
					return s, nil
				}
				if a.err != nil {
					return "", a.err
				}
			}
		}
	}
	if err := hisense.Pair(ctx, cfg, pin); err != nil {
		return fmt.Errorf("pairing failed: %w", err)
	}
	fmt.Printf("Paired. Start vela with --tv-host %s\n", host)
	return nil
}

func reset(o options) error {
	nothing := fmt.Errorf("nothing to reset, there is no password in %s. If Vela was started with --data, give reset the same --data <folder>", o.data)
	if _, err := os.Stat(o.data); errors.Is(err, fs.ErrNotExist) {
		return nothing // locking would create it
	}
	unlock, pid, err := lock(o.data)
	if pid > 0 {
		// The running server holds the sessions in memory, so it has to do this.
		if err := syscall.Kill(pid, syscall.SIGUSR1); err != nil {
			return fmt.Errorf("vela is running and could not be told: %w", err)
		}
		fmt.Println("Told the running vela to reset. The TV shows a new code.")
		return nil
	}
	if err != nil {
		return err
	}
	defer unlock()
	if !auth.Holds(o.data) {
		return nothing
	}
	a := auth.Open(auth.Options{Dir: o.data, Log: log.New(os.Stderr, "", 0)})
	if err := a.Reset(); err != nil {
		return err
	}
	fmt.Printf("Password erased in %s, every phone signed out.\n", o.data)
	return nil
}

var errInUse = errors.New("another vela is using this folder")

// lock keeps two servers from writing the same state. When another one holds
// it, pid says which.
func lock(dir string) (unlock func(), pid int, err error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, 0, err
	}
	f, err := os.OpenFile(filepath.Join(dir, "lock"), os.O_RDWR|os.O_CREATE, 0o600)
	if err != nil {
		return nil, 0, err
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		defer f.Close()
		b := make([]byte, 16)
		n, _ := f.Read(b)
		pid, _ := strconv.Atoi(strings.TrimSpace(string(b[:n])))
		return nil, pid, fmt.Errorf("%w: %s", errInUse, dir)
	}
	f.Truncate(0)
	f.WriteAt([]byte(strconv.Itoa(os.Getpid())), 0)
	return func() { f.Close() }, 0, nil
}
