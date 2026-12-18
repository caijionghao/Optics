package main

import (
	"bytes"
	"embed"
	"fmt"
	"io"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"strings"
)

//go:embed index.html style.css mark.svg app.mjs bench.mjs cavity.mjs cavity-bench.mjs cavity-layout.mjs cavity-view.mjs collection-view.mjs fit-worker.mjs icons.mjs medium.mjs physics.mjs project.mjs prescription.mjs theme.mjs
var assets embed.FS

func desktopHandler(host, preferencePath string) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /{$}", func(w http.ResponseWriter, _ *http.Request) {
		index, err := assets.ReadFile("index.html")
		if err != nil {
			http.Error(w, "The app files are unavailable", http.StatusInternalServerError)
			return
		}
		theme := "normal"
		if preference, err := os.ReadFile(preferencePath); err == nil && string(preference) == "night" {
			theme = "night"
		}
		document := bytes.Replace(index, []byte(`<html lang="en">`),
			[]byte(fmt.Sprintf(`<html lang="en" data-desktop data-theme="%s">`, theme)), 1)
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Write(document)
	})
	mux.HandleFunc("PUT /theme", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Origin") != "http://"+host {
			http.Error(w, "Unexpected origin", http.StatusForbidden)
			return
		}
		preference, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 6))
		if err != nil || (string(preference) != "normal" && string(preference) != "night") {
			http.Error(w, "Unknown theme", http.StatusBadRequest)
			return
		}
		if err := os.WriteFile(preferencePath, preference, 0600); err != nil {
			http.Error(w, "Could not save the theme", http.StatusInternalServerError)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
	mux.HandleFunc("GET /{asset}", func(w http.ResponseWriter, r *http.Request) {
		name := r.PathValue("asset")
		if name == "index.html" {
			http.Redirect(w, r, "/", http.StatusTemporaryRedirect)
			return
		}
		content, err := assets.ReadFile(name)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		mediaType := mime.TypeByExtension(filepath.Ext(name))
		if strings.HasSuffix(name, ".mjs") {
			mediaType = "text/javascript; charset=utf-8"
		}
		w.Header().Set("Content-Type", mediaType)
		w.Write(content)
	})
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Host != host {
			http.Error(w, "Unexpected host", http.StatusForbidden)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'")
		mux.ServeHTTP(w, r)
	})
}
