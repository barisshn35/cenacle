// SPDX-License-Identifier: AGPL-3.0-only

package preview

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"path"
	"strings"
	"time"
)

// Office converts Office and OpenDocument files to PDF with a Gotenberg
// service (LibreOffice) on an internal network (ADR 0064).
type Office struct {
	// URL is the service's base URL, e.g. http://office-previews:3000.
	URL    string
	Client *http.Client
}

// Limits of a conversion.
const (
	// MaxOfficeSize is the largest file converted.
	MaxOfficeSize = 50 << 20
	// MaxPDFSize is the largest preview kept.
	MaxPDFSize = 64 << 20
	// OfficeTimeout bounds one conversion.
	OfficeTimeout = 2 * time.Minute
)

// officeTypes are the extensions converted, by content type for files whose
// name has none of them.
var officeTypes = map[string]string{
	"application/msword": ".doc",
	"application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
	"application/vnd.ms-excel": ".xls",
	"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet":         ".xlsx",
	"application/vnd.ms-powerpoint":                                             ".ppt",
	"application/vnd.openxmlformats-officedocument.presentationml.presentation": ".pptx",
	"application/vnd.oasis.opendocument.text":                                   ".odt",
	"application/vnd.oasis.opendocument.spreadsheet":                            ".ods",
	"application/vnd.oasis.opendocument.presentation":                           ".odp",
	"application/rtf": ".rtf",
}

// OfficeExt is the extension a file is converted as; "" when it is not an
// Office or OpenDocument file.
func OfficeExt(contentType, name string) string {
	ext := strings.ToLower(path.Ext(name))
	for _, known := range officeTypes {
		if ext == known {
			return ext
		}
	}
	ct := strings.ToLower(strings.TrimSpace(strings.SplitN(contentType, ";", 2)[0]))
	return officeTypes[ct]
}

// ErrNotConverted is a document the converter refused or could not convert.
var ErrNotConverted = errors.New("preview: document not converted")

// ToPDF converts a document (ext from OfficeExt) and returns the PDF. The
// file is sent under a fixed name: the converter needs only its extension.
func (o *Office) ToPDF(ctx context.Context, doc io.Reader, ext string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(ctx, OfficeTimeout)
	defer cancel()
	body, form := io.Pipe()
	mw := multipart.NewWriter(form)
	go func() {
		part, err := mw.CreateFormFile("files", "document"+ext)
		if err == nil {
			_, err = io.Copy(part, io.LimitReader(doc, MaxOfficeSize+1))
		}
		if err == nil {
			err = mw.Close()
		}
		_ = form.CloseWithError(err)
	}()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimSuffix(o.URL, "/")+"/forms/libreoffice/convert", body)
	if err != nil {
		_ = body.Close()
		return nil, err
	}
	req.Header.Set("Content-Type", mw.FormDataContentType())
	client := o.Client
	if client == nil {
		client = http.DefaultClient
	}
	res, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer func() { _ = res.Body.Close() }()
	switch {
	case res.StatusCode == http.StatusOK:
	case res.StatusCode >= 400 && res.StatusCode < 500 && res.StatusCode != http.StatusTooManyRequests:
		// A broken, encrypted or too large document, or one LibreOffice ran
		// out of memory on: trying again will not help.
		return nil, fmt.Errorf("%w: status %d", ErrNotConverted, res.StatusCode)
	default:
		return nil, fmt.Errorf("preview: converter answered %d", res.StatusCode)
	}
	out, err := io.ReadAll(io.LimitReader(res.Body, MaxPDFSize+1))
	if err != nil {
		return nil, err
	}
	if len(out) > MaxPDFSize || !bytes.HasPrefix(out, []byte("%PDF-")) {
		return nil, fmt.Errorf("%w: not a PDF or too large", ErrNotConverted)
	}
	return out, nil
}
