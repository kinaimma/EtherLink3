// Package mtl reads CryEngine material files (CryXmlB binary XML, or plain XML) into the same material records
// m3d-proto/pull.py builds (shader, colours, textures, material layers, public params). Read-only.
package mtl

import (
	"bytes"
	"encoding/binary"
	"encoding/xml"
	"errors"
	"io"
	"path"
	"strings"
)

type El struct {
	Tag  string
	Keys []string
	Attr map[string]string
	Kids []*El
}

func (e *El) Get(k string) any {
	if v, ok := e.Attr[k]; ok {
		return v
	}
	return nil
}
func (e *El) S(k string) string { return e.Attr[k] }

// Child: first direct child with this tag (ElementTree find("./tag")).
func (e *El) Child(tag string) *El {
	for _, k := range e.Kids {
		if k.Tag == tag {
			return k
		}
	}
	return nil
}

// Path: direct children along a/b/c (findall("./a/b")).
func (e *El) Path(tags ...string) []*El {
	cur := []*El{e}
	for _, t := range tags {
		var next []*El
		for _, c := range cur {
			for _, k := range c.Kids {
				if k.Tag == t {
					next = append(next, k)
				}
			}
		}
		cur = next
	}
	return cur
}

// Descend: every element below with this tag, document order (findall(".//tag")).
func (e *El) Descend(tag string) []*El {
	// an explicit stack, not recursion: a deeply nested text file must not exhaust the goroutine stack
	var out []*El
	stack := []*El{e}
	for len(stack) > 0 {
		x := stack[len(stack)-1]
		stack = stack[:len(stack)-1]
		if x != e && x.Tag == tag {
			out = append(out, x)
		}
		for i := len(x.Kids) - 1; i >= 0; i-- {
			stack = append(stack, x.Kids[i])
		}
	}
	return out
}

func (e *El) attrs() map[string]any {
	m := map[string]any{}
	for k, v := range e.Attr {
		m[k] = v
	}
	return m
}

func Parse(b []byte) (*El, error) {
	if !bytes.HasPrefix(b, []byte("CryXmlB\x00")) {
		return parseText(b)
	}
	if len(b) < 44 {
		return nil, errors.New("mtl: truncated CryXmlB")
	}
	u := func(o int) int { return int(int32(binary.LittleEndian.Uint32(b[o:]))) }
	nnode, nattr, nchild, nstr := u(16), u(24), u(32), u(40)
	// the tables must fit before anything is sized from their counts (stress test 12-20)
	for _, c := range []int{nnode, nattr, nchild, nstr} {
		if c < 0 || c > len(b) {
			return nil, errors.New("mtl: truncated CryXmlB")
		}
	}
	p := 44
	if p+nnode*28+nchild*4+nattr*8+nstr > len(b) {
		return nil, errors.New("mtl: truncated CryXmlB")
	}
	type node struct{ tag, na, nc, fa, fc int }
	nodes := make([]node, nnode)
	for i := range nodes {
		q := p + i*28
		nodes[i] = node{tag: u(q), na: int(binary.LittleEndian.Uint16(b[q+8:])), nc: int(binary.LittleEndian.Uint16(b[q+10:])), fa: u(q + 16), fc: u(q + 20)}
	}
	p += nnode * 28
	kids := make([]int, nchild)
	for i := range kids {
		kids[i] = u(p + i*4)
	}
	p += nchild * 4
	attrs := make([][2]int, nattr)
	for i := range attrs {
		attrs[i] = [2]int{u(p + i*8), u(p + i*8 + 4)}
	}
	p += nattr * 8
	sd := b[p : p+nstr]
	s := func(o int) string {
		if o < 0 || o >= len(sd) {
			return ""
		}
		e := bytes.IndexByte(sd[o:], 0)
		if e < 0 {
			e = len(sd) - o
		}
		return string(sd[o : o+e])
	}
	els := make([]*El, nnode)
	for i, n := range nodes {
		if n.fa < 0 || n.fa > nattr-n.na {
			return nil, errors.New("mtl: CryXmlB attributes out of range")
		}
		el := &El{Tag: s(n.tag), Attr: map[string]string{}}
		for k := 0; k < n.na; k++ {
			a := attrs[n.fa+k]
			key := s(a[0])
			if _, dup := el.Attr[key]; !dup {
				el.Keys = append(el.Keys, key)
			}
			el.Attr[key] = s(a[1])
		}
		els[i] = el
	}
	// each node has one parent and the root none, so what hangs below the root is a tree: a child list naming an
	// ancestor or a shared child would make Descend loop or repeat itself (stress test 12-20)
	parented := make([]bool, nnode)
	for i, n := range nodes {
		if n.nc > 0 && (n.fc < 0 || n.fc > nchild-n.nc) {
			return nil, errors.New("mtl: CryXmlB children out of range")
		}
		for k := 0; k < n.nc; k++ {
			c := kids[n.fc+k]
			if c <= 0 || c >= nnode || parented[c] {
				return nil, errors.New("mtl: bad CryXmlB child")
			}
			parented[c] = true
			els[i].Kids = append(els[i].Kids, els[c])
		}
	}
	if len(els) == 0 {
		return nil, errors.New("mtl: empty")
	}
	return els[0], nil
}

func parseText(b []byte) (*El, error) {
	d := xml.NewDecoder(bytes.NewReader(b))
	d.Strict = false
	var stack []*El
	var root *El
	for {
		t, err := d.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, err
		}
		switch x := t.(type) {
		case xml.StartElement:
			el := &El{Tag: x.Name.Local, Attr: map[string]string{}}
			for _, a := range x.Attr {
				el.Keys = append(el.Keys, a.Name.Local)
				el.Attr[a.Name.Local] = a.Value
			}
			if len(stack) > 0 {
				stack[len(stack)-1].Kids = append(stack[len(stack)-1].Kids, el)
			} else if root == nil {
				root = el
			}
			stack = append(stack, el)
		case xml.EndElement:
			if len(stack) > 0 {
				stack = stack[:len(stack)-1]
			}
		}
	}
	if root == nil {
		return nil, errors.New("mtl: no root element")
	}
	return root, nil
}

// Reader gets a file from the game data by its path (as written in the material, without "Data/"); nil if missing.
type Reader func(p string) []byte

// TexName: the converted texture name pull.py gives a texture path, or nil when the game has no such .dds.
func TexName(p string, exists func(string) bool) any {
	if p == "" {
		return nil
	}
	k := strings.ToLower(strings.ReplaceAll(p, "\\", "/"))
	stem := strings.TrimSuffix(k, path.Ext(k))
	if !exists(stem + ".dds") {
		return nil
	}
	return strings.ReplaceAll(stem, "/", "__") + ".png"
}

type Loader struct {
	Read   Reader
	Exists func(string) bool
	Names  map[string]string // converted name -> texture path without extension (filled as materials load)
}

func (l *Loader) tex(p string) any {
	n := TexName(p, l.Exists)
	if s, ok := n.(string); ok && l.Names != nil {
		k := strings.ToLower(strings.ReplaceAll(p, "\\", "/"))
		l.Names[s] = strings.TrimSuffix(k, path.Ext(k))
	}
	return n
}

func (l *Loader) layer(p string) map[string]any {
	if p == "" {
		return map[string]any{}
	}
	b := l.Read(p)
	if b == nil {
		return map[string]any{}
	}
	x, err := Parse(b)
	if err != nil {
		return map[string]any{}
	}
	m := x
	if x.Child("Textures") == nil {
		if ds := x.Descend("Material"); len(ds) > 0 && len(ds[0].Kids) > 0 { // ElementTree: a childless element is falsy
			m = ds[0]
		}
	}
	t := map[string]string{}
	in := map[*El]bool{} // inside one of the Textures elements (findall(".//Textures/Texture"))
	for _, ts := range m.Descend("Textures") {
		for _, k := range ts.Kids {
			in[k] = true
		}
	}
	for _, tt := range m.Descend("Texture") {
		if tt != nil && in[tt] {
			t[tt.S("Map")] = tt.S("File")
		}
	}
	var pp map[string]string
	if c := m.Child("PublicParams"); c != nil {
		pp = c.Attr
	}
	ddna := t["TexSlot2"]
	if ddna == "" {
		ddna = t["TexSlot3"]
	}
	get := func(k string) any {
		if v, ok := pp[k]; ok {
			return v
		}
		return nil
	}
	return map[string]any{"diff": l.tex(t["TexSlot1"]), "ddna": l.tex(ddna),
		"Diffuse": m.Get("Diffuse"), "Specular": m.Get("Specular"), "Shininess": m.Get("Shininess"),
		"TintMode": get("TintMode"), "WearSpecularColor": get("WearSpecularColor"), "WearGlossiness": get("WearGlossiness")}
}

func (l *Loader) material(el *El) map[string]any {
	gen := el.S("StringGenMask")
	m := map[string]any{"name": el.Get("Name"), "shader": el.Get("Shader"), "gen": gen,
		"diffuse": el.Get("Diffuse"), "specular": el.Get("Specular"), "shininess": el.Get("Shininess"),
		"opacity": el.Get("Opacity"), "alphatest": el.Get("AlphaTest"), "flags": el.Get("MtlFlags"),
		"textures": map[string]any{}, "layers": []any{}, "params": map[string]any{}}
	tx := m["textures"].(map[string]any)
	for _, t := range el.Path("Textures", "Texture") {
		f := t.Get("File")
		var fs string
		if f != nil {
			fs = f.(string)
		}
		tx[t.S("Map")] = map[string]any{"file": f, "png": l.tex(fs)}
	}
	var layers []any
	for _, L := range el.Path("MatLayers", "Layer") {
		lay := L.attrs()
		for k, v := range l.layer(L.S("Path")) {
			lay[k] = v
		}
		layers = append(layers, lay)
	}
	if layers != nil {
		m["layers"] = layers
	}
	m["emissive"] = el.Get("Emissive")
	m["glow"] = el.Get("Glow")
	if pp := el.Child("PublicParams"); pp != nil {
		m["params"] = pp.attrs()
	}
	return m
}

// Load: every sub-material of a .mtl (or the material itself), nil when the file is missing.
func (l *Loader) Load(p string) []map[string]any {
	b := l.Read(p)
	if b == nil {
		return nil
	}
	x, err := Parse(b)
	if err != nil {
		return nil
	}
	subs := x.Path("SubMaterials", "Material")
	if len(subs) == 0 {
		subs = []*El{x}
	}
	out := make([]map[string]any, len(subs))
	for i, s := range subs {
		out[i] = l.material(s)
	}
	return out
}
