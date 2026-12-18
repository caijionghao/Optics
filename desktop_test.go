package main

import (
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
)

func TestDesktopAssetsAndTheme(t *testing.T) {
	const origin = "http://127.0.0.1:3100"
	handler := desktopHandler("127.0.0.1:3100", filepath.Join(t.TempDir(), "theme"))
	request := func(method, url, caller, body string) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(method, url, strings.NewReader(body))
		if caller != "" {
			req.Header.Set("Origin", caller)
		}
		recorder := httptest.NewRecorder()
		handler.ServeHTTP(recorder, req)
		return recorder
	}

	if index := request("GET", origin+"/", "", ""); index.Code != http.StatusOK ||
		!strings.Contains(index.Body.String(), `data-desktop data-theme="normal"`) {
		t.Fatal("expected the embedded app in the normal theme")
	}
	for _, module := range []string{"theme.mjs", "app.mjs", "fit-worker.mjs", "medium.mjs", "collection-view.mjs", "cavity-bench.mjs", "cavity-layout.mjs"} {
		response := request("GET", origin+"/"+module, "", "")
		if response.Code != http.StatusOK || !strings.HasPrefix(response.Header().Get("Content-Type"), "text/javascript") {
			t.Errorf("%s did not load as a JavaScript module", module)
		}
	}
	if response := request("PUT", origin+"/theme", "https://example.com", "night"); response.Code != http.StatusForbidden {
		t.Errorf("unexpected status for a cross-origin write: %d", response.Code)
	}
	if response := request("PUT", origin+"/theme", origin, "unknown"); response.Code != http.StatusBadRequest {
		t.Errorf("unexpected status for an invalid theme: %d", response.Code)
	}
	if response := request("PUT", origin+"/theme", origin, "night"); response.Code != http.StatusNoContent {
		t.Fatalf("the theme did not save: %d", response.Code)
	}
	if index := request("GET", origin+"/", "", ""); !strings.Contains(index.Body.String(), `data-desktop data-theme="night"`) {
		t.Fatal("the saved night theme was not restored")
	}
}
