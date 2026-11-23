// SPDX-License-Identifier: AGPL-3.0-only

package preview

import (
	"archive/zip"
	"bytes"
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
)

func TestOfficeExt(t *testing.T) {
	for _, c := range []struct{ ct, name, want string }{
		{"application/octet-stream", "Plan.DOCX", ".docx"},
		{"", "sheet.ods", ".ods"},
		{"application/vnd.ms-powerpoint", "deck", ".ppt"},
		{"application/rtf; charset=x", "letter", ".rtf"},
		{"application/pdf", "doc.pdf", ""},
		{"text/plain", "notes.txt", ""},
		{"", "archive.docx.zip", ""},
	} {
		if got := OfficeExt(c.ct, c.name); got != c.want {
			t.Errorf("OfficeExt(%q, %q) = %q, want %q", c.ct, c.name, got, c.want)
		}
	}
}

func TestOfficeToPDFAnswers(t *testing.T) {
	var status int
	var answer string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(status)
		_, _ = w.Write([]byte(answer))
	}))
	defer srv.Close()
	o := &Office{URL: srv.URL + "/"}
	for _, c := range []struct {
		status       int
		answer       string
		notConverted bool
		ok           bool
	}{
		{http.StatusOK, "%PDF-1.7 x", false, true},
		{http.StatusOK, "<html>not a pdf</html>", true, false},
		{http.StatusBadRequest, "", true, false},
		{http.StatusUnprocessableEntity, "", true, false},
		{http.StatusServiceUnavailable, "", false, false},
	} {
		status, answer = c.status, c.answer
		pdf, err := o.ToPDF(context.Background(), strings.NewReader("doc"), ".docx")
		if c.ok != (err == nil) || c.notConverted != errors.Is(err, ErrNotConverted) || (c.ok && string(pdf) != c.answer) {
			t.Errorf("%d %q: %q %v", c.status, c.answer, pdf, err)
		}
	}
	// A preview larger than kept is refused.
	status, answer = http.StatusOK, "%PDF-"+strings.Repeat("x", MaxPDFSize)
	if _, err := o.ToPDF(context.Background(), strings.NewReader("doc"), ".docx"); !errors.Is(err, ErrNotConverted) {
		t.Errorf("huge preview: %v", err)
	}
}

// With CENACLE_TEST_OFFICE_URL naming a Gotenberg service, a real document
// is converted (deploy/compose/office-previews.yml).
func TestOfficeToPDFWithGotenberg(t *testing.T) {
	url := os.Getenv("CENACLE_TEST_OFFICE_URL")
	if url == "" {
		t.Skip("CENACLE_TEST_OFFICE_URL not set")
	}
	var doc bytes.Buffer
	z := zip.NewWriter(&doc)
	for name, body := range map[string]string{
		"[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
		"_rels/.rels":         `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
		"word/document.xml":   `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Plan</w:t></w:r></w:p></w:body></w:document>`,
	} {
		w, _ := z.Create(name)
		_, _ = w.Write([]byte(body))
	}
	_ = z.Close()
	o := &Office{URL: url}
	pdf, err := o.ToPDF(context.Background(), &doc, ".docx")
	if err != nil || !bytes.HasPrefix(pdf, []byte("%PDF-")) {
		t.Fatalf("docx: %d bytes, %v", len(pdf), err)
	}
	if _, err := o.ToPDF(context.Background(), strings.NewReader("not a document"), ".xlsx"); err == nil {
		t.Log("LibreOffice made a PDF of garbage") // allowed: it opens almost anything
	}
}
