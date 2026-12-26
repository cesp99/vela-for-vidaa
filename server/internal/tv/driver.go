// Package tv is the seam between the server and the actual television: the
// things a web page cannot do itself, like volume, power and switching to HDMI.
package tv

import "context"

// Caps says what a driver can do right now. It may change while running, for
// example once the set has been paired.
type Caps struct {
	Volume bool `json:"volume"` // volup, voldown, mute
	Power  bool `json:"power"`
	Source bool `json:"source"` // tv, hdmi1, hdmi2, hdmi3, av
	App    bool `json:"app"`    // youtube, ...
	// Keys: arrows, select, back and home reach whatever the television is
	// showing, not just Vela. Internal to the server; phones are not told.
	Keys bool `json:"-"`
}

// Driver controls one television. Methods must be safe for concurrent use, must
// honour ctx, and must return quickly with an error when the set is away.
type Driver interface {
	Name() string
	Caps() Caps
	// Key sends one press. Names are the protocol's: up, down, left, right,
	// select, back, home, menu, volup, voldown, mute, power.
	Key(ctx context.Context, key string) error
	Source(ctx context.Context, id string) error // catalogue id: tv, hdmi1, hdmi2, hdmi3, av
	App(ctx context.Context, id string) error    // catalogue id: youtube, airplay, music
	// OnCaps registers one callback for when Caps changes.
	OnCaps(func())
	Close() error
}

// None is a television nobody can reach yet: every capability is off.
type None struct{}

func (None) Name() string                         { return "none" }
func (None) Caps() Caps                           { return Caps{} }
func (None) Key(context.Context, string) error    { return ErrUnsupported }
func (None) Source(context.Context, string) error { return ErrUnsupported }
func (None) App(context.Context, string) error    { return ErrUnsupported }
func (None) OnCaps(func())                        {}
func (None) Close() error                         { return nil }
