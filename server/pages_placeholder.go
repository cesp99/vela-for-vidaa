//go:build !pages

package main

import (
	"embed"
	"io/fs"
)

// Lets the program build, and its tests run, before the pages exist.
//
//go:embed placeholder
var embedded embed.FS

func pages() fs.FS {
	sub, _ := fs.Sub(embedded, "placeholder")
	return sub
}
