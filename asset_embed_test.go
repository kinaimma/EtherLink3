package main

import (
	"net/http/httptest"
	"testing"
)

func TestBuiltinAsset(t *testing.T) {
	if len(uiAssets) < 100 {
		t.Fatalf("only %d built-in assets", len(uiAssets))
	}
	g := &gameData{dir: t.TempDir()}
	w := httptest.NewRecorder()
	g.handleAsset(w, httptest.NewRequest("GET", "/api/asset?p=UI/SharedAssets/ManufacturerLogos/Branding_BitZeros_logo.tif", nil))
	if w.Code != 200 || w.Body.Len() < 100 || w.Header().Get("Content-Type") != "image/png" {
		t.Fatalf("got %d %d %s", w.Code, w.Body.Len(), w.Header().Get("Content-Type"))
	}
}
