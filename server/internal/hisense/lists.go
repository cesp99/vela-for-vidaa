package hisense

import (
	"encoding/json"
	"strings"
)

// source is one entry of the set's source list. Ids differ between models (HDMI 1
// is "3" on some and "4" on others), so the name decides and the id is echoed back.
type source struct {
	ID      looseString `json:"sourceid"`
	Name    looseString `json:"sourcename"`
	Display looseString `json:"displayname"`
}

// sourceNames: Vela's ids, and what a set may call them once squashed.
var sourceNames = map[string][]string{
	"tv":    {"TV", "DTV", "LIVETV"},
	"hdmi1": {"HDMI1"},
	"hdmi2": {"HDMI2"},
	"hdmi3": {"HDMI3"},
	"av":    {"AV", "AV1", "COMPOSITE"},
}

func parseSources(payload []byte) []source {
	var list []source
	if json.Unmarshal(payload, &list) != nil {
		return nil
	}
	return list
}

// findSource prefers the set's own name for an input over the label its owner may
// have given it, which could say anything.
func findSource(list []source, id string) *source {
	for _, field := range []func(source) string{
		func(s source) string { return string(s.Name) },
		func(s source) string { return string(s.ID) },
		func(s source) string { return string(s.Display) },
	} {
		for _, want := range sourceNames[id] {
			for i := range list {
				got := squash(field(list[i]))
				// "HDMI1-ARC" and "HDMI2-0" are still HDMI 1 and 2; "HDMI10" is not HDMI 1.
				if base, _, _ := strings.Cut(got, "-"); base == want {
					return &list[i]
				}
			}
		}
	}
	return nil
}

func squash(s string) string {
	s = strings.ToUpper(s)
	s = strings.NewReplacer("(", "-", "/", "-").Replace(s)
	return strings.NewReplacer(" ", "", "_", "", ")", "").Replace(s)
}

// parseYouTube finds YouTube in the app list and returns the message that opens it:
// the set's own entry, sent back. ok is false if the payload is not an app list.
func parseYouTube(payload []byte) (launch string, ok bool) {
	var list []map[string]json.RawMessage
	if json.Unmarshal(payload, &list) != nil {
		return "", false
	}
	for _, app := range list {
		var name string
		json.Unmarshal(app["name"], &name)
		if !strings.EqualFold(strings.TrimSpace(name), "YouTube") { // not YouTube Kids
			continue
		}
		msg := map[string]json.RawMessage{}
		for _, k := range []string{"appId", "name", "url", "urlType", "storeType"} {
			if v, ok := app[k]; ok {
				msg[k] = v
			}
		}
		b, err := json.Marshal(msg)
		return string(b), err == nil
	}
	return "", true
}

// parseLaunch finds our own app in the app list and returns the message that
// opens it: the set's own entry, sent back. want is matched against each entry's
// Id first, then its AppName, both case-insensitively. ok is false if the payload
// is not an app list.
func parseLaunch(payload []byte, want string) (launch string, ok bool) {
	var list []map[string]json.RawMessage
	if json.Unmarshal(payload, &list) != nil {
		return "", false
	}
	want = strings.TrimSpace(want)
	if want == "" {
		return "", true
	}
	field := func(app map[string]json.RawMessage, key string) string {
		var s looseString // appId may arrive as a bare number
		if raw, ok := app[key]; ok {
			s.UnmarshalJSON(raw)
		}
		return strings.TrimSpace(string(s))
	}
	for _, key := range []string{"appId", "name"} { // Id wins over AppName
		for _, app := range list {
			if !strings.EqualFold(field(app, key), want) {
				continue
			}
			msg := map[string]json.RawMessage{}
			for _, k := range []string{"appId", "name", "url", "urlType", "storeType"} {
				if v, ok := app[k]; ok {
					msg[k] = v
				}
			}
			b, err := json.Marshal(msg)
			return string(b), err == nil
		}
	}
	return "", true
}

// looseString reads a string the set may also send as a bare number.
type looseString string

func (s *looseString) UnmarshalJSON(b []byte) error {
	var v string
	if json.Unmarshal(b, &v) != nil {
		v = string(b)
	}
	*s = looseString(v)
	return nil
}
