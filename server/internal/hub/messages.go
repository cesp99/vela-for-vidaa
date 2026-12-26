package hub

import (
	"encoding/json"

	"vela/internal/tv"
)

// The shapes in src/link/protocol.ts.

const (
	maxID    = 64
	maxIDs   = 64
	phoneMax = 8 << 10  // a phone's largest frame: a long text field
	tvMax    = 64 << 10 // the TV's: a whole state
)

type fromPhone struct {
	T    string   `json:"t"`
	K    string   `json:"k"`
	ID   string   `json:"id"`
	V    string   `json:"v"`
	Done bool     `json:"done"`
	IDs  []string `json:"ids"`
}

type fromTV struct {
	T    string          `json:"t"`
	S    json.RawMessage `json:"s"`
	What string          `json:"what"`
	ID   string          `json:"id"`
	R    *report         `json:"r"`
}

// report is what the TV's page tells us about the browser it runs in. It is only
// ever written to this machine's log: a television has no console of its own, so
// this is how we learn whether Vela is smooth there. See Report in protocol.ts.
type report struct {
	Engine string  `json:"engine"`
	W      int     `json:"w"`
	H      int     `json:"h"`
	DPR    float64 `json:"dpr"`
	Full   bool    `json:"full"`
	Frames int     `json:"frames"`
	Late   int     `json:"late"`
	Worst  float64 `json:"worst"`
}

type keyMsg struct {
	T string `json:"t"`
	K string `json:"k"`
}

type openMsg struct {
	T  string `json:"t"`
	ID string `json:"id"`
}

type textMsg struct {
	T    string `json:"t"`
	V    string `json:"v"`
	Done bool   `json:"done,omitempty"`
}

type orderMsg struct {
	T   string   `json:"t"`
	IDs []string `json:"ids"`
}

type helloMsg struct {
	T    string  `json:"t"`
	Name string  `json:"name"`
	Caps tv.Caps `json:"caps"`
	TV   bool    `json:"tv"`
}

type tvMsg struct {
	T    string  `json:"t"`
	On   bool    `json:"on"`
	Caps tv.Caps `json:"caps"`
}

type byeMsg struct {
	T   string `json:"t"`
	Why string `json:"why"`
}

type phoneInfo struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Online bool   `json:"online"`
	Seen   int64  `json:"seen"`
}

type pairMsg struct {
	T      string      `json:"t"`
	URL    string      `json:"url"`
	Code   *string     `json:"code"`
	Phones []phoneInfo `json:"phones"`
	Caps   tv.Caps     `json:"caps"`
}

func encode(v any) []byte {
	b, err := json.Marshal(v)
	if err != nil {
		panic(err) // plain structs of strings and booleans
	}
	return b
}
