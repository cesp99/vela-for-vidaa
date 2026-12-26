//go:build pages

package main

import (
	"embed"
	"io/fs"
)

// Filled by build.sh from ../dist.
//
//go:embed all:web
var embedded embed.FS

func pages() fs.FS {
	sub, _ := fs.Sub(embedded, "web")
	return sub
}
