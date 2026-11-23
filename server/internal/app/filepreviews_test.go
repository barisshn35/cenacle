// SPDX-License-Identifier: AGPL-3.0-only

package app_test

import (
	"context"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/Cenacle-TR/cenacle/server/internal/chat"
	"github.com/Cenacle-TR/cenacle/server/internal/preview"
	"github.com/Cenacle-TR/cenacle/server/internal/store"
)

// fakeConverter answers like Gotenberg's LibreOffice route: a PDF for a
// document, 400 for one named "document.xlsx" (a broken spreadsheet).
func fakeConverter(t *testing.T) (*httptest.Server, *atomic.Int32) {
	t.Helper()
	var calls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.Method != http.MethodPost || r.URL.Path != "/forms/libreoffice/convert" {
			http.NotFound(w, r)
			return
		}
		f, hdr, err := r.FormFile("files")
		if err != nil {
			http.Error(w, "no file", http.StatusBadRequest)
			return
		}
		data, _ := io.ReadAll(f)
		if hdr.Filename == "document.xlsx" {
			http.Error(w, "malformed", http.StatusBadRequest)
			return
		}
		w.Header().Set("Content-Type", "application/pdf")
		_, _ = io.WriteString(w, "%PDF-1.7 "+hdr.Filename+" "+string(data))
	}))
	t.Cleanup(srv.Close)
	return srv, &calls
}

func TestOfficeFilePreviews(t *testing.T) {
	conv, calls := fakeConverter(t)
	office := &preview.Office{URL: conv.URL}
	s := newStack(t, newShared(t), options{files: true, office: office})
	ayse := s.user("sub-a", "Ayşe")
	mert := s.user("sub-m", "Mert")
	general := s.general(ayse)
	s.general(mert)
	previewer := &chat.FilePreviewer{Queries: store.New(s.pool), Files: s.bg.Files}

	docx := s.uploadFile(ayse, general, "Plan Q3.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", []byte("plan"))
	odt := s.uploadFile(ayse, general, "notes", "application/vnd.oasis.opendocument.text", []byte("notes"))
	broken := s.uploadFile(ayse, general, "sums.xlsx", "application/octet-stream", []byte("broken"))
	text := s.uploadFile(ayse, general, "readme.txt", "text/plain", []byte("text"))
	if res := s.call(http.MethodPost, "/api/channels/"+general+"/messages", ayse, map[string]any{
		"body": "see", "nonce": "previews-1", "file_ids": []string{docx.ID, odt.ID, broken.ID, text.ID},
	}, nil); res.StatusCode != http.StatusCreated {
		t.Fatalf("send = %d", res.StatusCode)
	}
	if status, _, _ := s.get(mert, "/api/files/"+docx.ID+"/preview"); status != http.StatusNotFound {
		t.Errorf("preview before conversion = %d", status)
	}

	// The Office files are converted, the text file is not sent at all.
	if n, err := previewer.Run(context.Background()); err != nil || n != 2 {
		t.Fatalf("run = %d %v", n, err)
	}
	if calls.Load() != 3 {
		t.Errorf("converter called %d times, want 3", calls.Load())
	}
	if n, err := previewer.Run(context.Background()); err != nil || n != 0 || calls.Load() != 3 {
		t.Errorf("second run = %d %v (calls %d): converted again", n, err, calls.Load())
	}
	var page struct {
		Messages []struct {
			Files []struct {
				ID         string `json:"id"`
				HasPreview *bool  `json:"has_preview"`
			} `json:"files"`
		} `json:"messages"`
	}
	s.call(http.MethodGet, "/api/channels/"+general+"/messages", mert, nil, &page)
	previews := map[string]bool{}
	for _, m := range page.Messages {
		for _, f := range m.Files {
			previews[f.ID] = f.HasPreview != nil && *f.HasPreview
		}
	}
	if !previews[docx.ID] || !previews[odt.ID] || previews[broken.ID] || previews[text.ID] {
		t.Errorf("has_preview = %v", previews)
	}

	status, hdr, body := s.get(mert, "/api/files/"+docx.ID+"/preview")
	if status != http.StatusOK || hdr.Get("Content-Type") != "application/pdf" ||
		!strings.HasPrefix(hdr.Get("Content-Disposition"), "inline") ||
		!strings.Contains(hdr.Get("Content-Disposition"), "Plan Q3.pdf") ||
		!strings.Contains(hdr.Get("Content-Security-Policy"), "sandbox") ||
		string(body) != "%PDF-1.7 document.docx plan" {
		t.Errorf("preview = %d %v %q", status, hdr, body)
	}
	if status, _, body := s.get(mert, "/api/files/"+odt.ID+"/preview"); status != http.StatusOK || string(body) != "%PDF-1.7 document.odt notes" {
		t.Errorf("odt preview = %d %q", status, body)
	}
	for _, id := range []string{broken.ID, text.ID} {
		if status, _, _ := s.get(mert, "/api/files/"+id+"/preview"); status != http.StatusNotFound {
			t.Errorf("no preview = %d", status)
		}
	}
	if status, _, _ := s.get("", "/api/files/"+docx.ID+"/preview"); status != http.StatusUnauthorized {
		t.Errorf("signed out = %d", status)
	}

	// With the converter away, files wait for it.
	later := s.uploadFile(ayse, general, "later.pptx", "", []byte("slides"))
	ln, _ := net.Listen("tcp", "127.0.0.1:0")
	office.URL = "http://" + ln.Addr().String()
	_ = ln.Close()
	if n, err := previewer.Run(context.Background()); err == nil || n != 0 {
		t.Errorf("converter away = %d %v", n, err)
	}
	office.URL = conv.URL
	if n, err := previewer.Run(context.Background()); err != nil || n != 1 {
		t.Errorf("converter back = %d %v", n, err)
	}

	// A preview goes with its file.
	if _, err := s.bg.Files.Store.Open(context.Background(), "previews/"+later.ID); err != nil {
		t.Fatalf("stored preview: %v", err)
	}
	if res := s.call(http.MethodDelete, "/api/files/"+later.ID, ayse, nil, nil); res.StatusCode != http.StatusNoContent {
		t.Fatalf("delete upload = %d", res.StatusCode)
	}
	if _, err := s.bg.Files.Store.Open(context.Background(), "previews/"+later.ID); err == nil {
		t.Error("preview kept after the file was deleted")
	}
}

// Without a converter, Office files wait for nothing.
func TestOfficeFilesWithoutConverter(t *testing.T) {
	s := newStack(t, newShared(t), options{files: true})
	ayse := s.user("sub-a", "Ayşe")
	general := s.general(ayse)
	s.uploadFile(ayse, general, "plan.docx", "", []byte("plan"))
	rows, err := store.New(s.pool).PendingFilePreviews(context.Background(), 10)
	if err != nil || len(rows) != 0 {
		t.Errorf("pending without a converter = %v %v", rows, err)
	}
}
