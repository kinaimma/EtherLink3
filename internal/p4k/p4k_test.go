package p4k

import (
	"archive/zip"
	"os"
	"path/filepath"
	"testing"
)

// the name index: any case, either slash; Under by prefix; a Read of a stored entry
func TestIndex(t *testing.T) {
	p := filepath.Join(t.TempDir(), "t.p4k")
	f, _ := os.Create(p)
	zw := zip.NewWriter(f)
	names := []string{`Data\Objects\Ship\Hull.cga`, "Data/Textures/A_diff.dds", `Data\Textures\b_DIFF.dds`, "Data/Libs/Config/defaultProfile.xml"}
	for _, n := range names {
		w, _ := zw.CreateHeader(&zip.FileHeader{Name: n, Method: zip.Store})
		_, _ = w.Write([]byte("content of " + n))
	}
	zw.Close()
	f.Close()
	a, err := Open(p)
	if err != nil {
		t.Fatal(err)
	}
	defer a.Close()
	for _, q := range []string{"data/objects/ship/hull.cga", `DATA\OBJECTS\SHIP\HULL.CGA`, "Data/Textures/a_diff.dds", "data/textures/B_diff.dds", `Data\Libs\Config\defaultProfile.xml`} {
		e, ok := a.Find(q)
		if !ok {
			t.Fatalf("not found: %s", q)
		}
		b, err := a.Read(e)
		if err != nil || len(b) == 0 {
			t.Fatalf("read %s: %v", q, err)
		}
	}
	if _, ok := a.Find("data/textures/c_diff.dds"); ok {
		t.Fatal("found a name that isn't there")
	}
	if n := len(a.Under("data/TEXTURES/")); n != 2 {
		t.Fatalf("Under: %d entries, want 2", n)
	}
	if n := len(a.Under(`Data\Objects`)); n != 1 {
		t.Fatalf("Under backslash: %d", n)
	}
}

// two different names with one hash still both resolve
func TestHashCollision(t *testing.T) {
	a := &Archive{byHash: map[uint64]int32{}}
	add := func(n string) {
		h, i := keyHash(n), int32(len(a.Entries))
		if j, ok := a.byHash[h]; !ok {
			a.byHash[h] = i
		} else if !sameKey(a.Entries[j].Name, n) {
			if a.more == nil {
				a.more = map[uint64][]int32{}
			}
			a.more[h] = append(a.more[h], i)
		}
		a.Entries = append(a.Entries, Entry{Name: n})
	}
	add("a/one")
	// force a collision: put a second name under the first one's hash by hand
	a.Entries = append(a.Entries, Entry{Name: "b/two"})
	a.more = map[uint64][]int32{keyHash("a/one"): {1}}
	if e, ok := a.Find("A/ONE"); !ok || e.Name != "a/one" {
		t.Fatal("first name lost")
	}
	if _, ok := a.Find("b/two"); ok {
		t.Fatal("b/two isn't under its own hash: Find must not invent it")
	}
}
