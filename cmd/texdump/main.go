// texdump: one game texture to PNG (testing).
//
//	texdump <Data.p4k> <texture path without Data/, .dds or .tif> <out.png> [maxDim] [alpha]
package main

import (
	"fmt"
	"image/png"
	"os"
	"strconv"

	"sccompanion/internal/p4k"
	"sccompanion/internal/tex"
)

func main() {
	if len(os.Args) < 4 {
		fmt.Fprintln(os.Stderr, "usage: texdump <Data.p4k> <texture> <out.png> [maxDim] [alpha]")
		os.Exit(2)
	}
	a, err := p4k.Open(os.Args[1])
	if err != nil {
		panic(err)
	}
	md := 2048
	if len(os.Args) > 4 {
		md, _ = strconv.Atoi(os.Args[4])
	}
	img, h, err := tex.Load(a, os.Args[2], len(os.Args) > 5, md)
	if err != nil {
		panic(err)
	}
	f, _ := os.Create(os.Args[3])
	defer f.Close()
	_ = png.Encode(f, img)
	fmt.Printf("%dx%d %+v\n", img.Bounds().Dx(), img.Bounds().Dy(), h)
}
