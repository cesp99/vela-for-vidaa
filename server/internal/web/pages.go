package web

import (
	"crypto/sha256"
	"encoding/base64"
	"io/fs"
	"net/http"
	"path"
	"regexp"
	"strings"
)

// The television has no table of file types to ask.
var types = map[string]string{
	".js":          "text/javascript; charset=utf-8",
	".css":         "text/css; charset=utf-8",
	".woff2":       "font/woff2",
	".webp":        "image/webp",
	".png":         "image/png",
	".jpg":         "image/jpeg",
	".svg":         "image/svg+xml",
	".ico":         "image/x-icon",
	".json":        "application/json",
	".webmanifest": "application/manifest+json",
}

func (s *Server) page(w http.ResponseWriter, r *http.Request, name string) {
	b, err := fs.ReadFile(s.pages, name)
	if err != nil {
		http.Error(w, "This page has not been built yet.", http.StatusServiceUnavailable)
		return
	}
	h := w.Header()
	h.Set("Content-Type", "text/html; charset=utf-8")
	h.Set("Content-Security-Policy", policy(b, r.Host))
	w.Write(b)
}

// files serves one flat folder of the pages.
func (s *Server) files(folder, cache string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		name := r.PathValue("name")
		kind := types[path.Ext(name)]
		b, err := fs.ReadFile(s.pages, folder+"/"+name) // refuses ".." and the like
		if err != nil || kind == "" {
			http.NotFound(w, r)
			return
		}
		h := w.Header()
		h.Set("Content-Type", kind)
		h.Set("Cache-Control", cache)
		w.Write(b)
	}
}

const nothing = "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

var styleBlock = regexp.MustCompile(`(?is)<style[^>]*>(.*?)</style>`)

// policy allows what the pages are made of and nothing else. A <style> block is
// allowed by its hash. style="" attributes cannot be, so they are allowed as
// such; plain style-src is only for engines too old to tell the two apart.
//
// The WebSocket is named because 'self' does not cover ws: in older engines.
// host is safe to repeat here: hostOK has already been over it.
func policy(page []byte, host string) string {
	hashes := ""
	for _, m := range styleBlock.FindAllSubmatch(page, -1) {
		sum := sha256.Sum256(m[1])
		hashes += " 'sha256-" + base64.StdEncoding.EncodeToString(sum[:]) + "'"
	}
	return strings.Join([]string{
		nothing,
		"script-src 'self'",
		"style-src 'self' 'unsafe-inline'",
		"style-src-elem 'self'" + hashes,
		"style-src-attr 'unsafe-inline'",
		"img-src 'self' data:",
		"font-src 'self'",
		"manifest-src 'self'",
		"connect-src 'self' ws://" + host,
	}, "; ")
}
