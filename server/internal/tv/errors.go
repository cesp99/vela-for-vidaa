package tv

import "errors"

// ErrUnsupported: this driver cannot do that. ErrAway: the set did not answer.
var (
	ErrUnsupported = errors.New("tv: not supported")
	ErrAway        = errors.New("tv: not reachable")
)
