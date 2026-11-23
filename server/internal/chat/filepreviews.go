// SPDX-License-Identifier: AGPL-3.0-only

package chat

import (
	"bytes"
	"context"
	"errors"
	"log/slog"
	"net"

	"github.com/Cenacle-TR/cenacle/server/internal/preview"
	"github.com/Cenacle-TR/cenacle/server/internal/store"
)

// FilePreviewer converts new Office and OpenDocument files to PDF previews
// with the installation's converter (ADR 0064).
type FilePreviewer struct {
	Queries *store.Queries
	Files   *Files
	Log     *slog.Logger
}

// One converter process works through them one at a time.
const filePreviewBatch = 5

// Run implements jobs.Runner: a batch of files waiting for a preview.
func (p *FilePreviewer) Run(ctx context.Context) (int, error) {
	if p.Files == nil || p.Files.Store == nil || p.Files.Office == nil {
		return 0, nil
	}
	rows, err := p.Queries.PendingFilePreviews(ctx, filePreviewBatch)
	if err != nil {
		return 0, err
	}
	done := 0
	for _, file := range rows {
		// Marked first: a document that crashes or hangs the converter is
		// not tried again and again.
		if _, err := p.Queries.SetFilePreview(ctx, store.SetFilePreviewParams{ID: file.ID, PreviewState: "none"}); err != nil {
			return done, err
		}
		ok, err := p.convert(ctx, file)
		if err != nil {
			// The converter is away: the file waits for the next run.
			_, _ = p.Queries.SetFilePreview(context.WithoutCancel(ctx), store.SetFilePreviewParams{ID: file.ID, PreviewState: "pending"})
			return done, err
		}
		if !ok {
			continue
		}
		n, err := p.Queries.SetFilePreview(ctx, store.SetFilePreviewParams{ID: file.ID, PreviewState: "done"})
		if err != nil || n == 0 {
			// Deleted while it was converted: its preview goes too.
			_ = p.Files.Store.Remove(context.WithoutCancel(ctx), previewKey(file.ID))
			if err != nil {
				return done, err
			}
			continue
		}
		done++
	}
	return done, nil
}

// convert stores the PDF of a file; false when the document cannot be
// converted, an error when the converter could not be asked.
func (p *FilePreviewer) convert(ctx context.Context, file store.PendingFilePreviewsRow) (bool, error) {
	ext := preview.OfficeExt(file.ContentType, file.Name)
	if ext == "" || file.Size > preview.MaxOfficeSize {
		return false, nil
	}
	obj, err := p.Files.Store.Open(ctx, fileKey(file.ID))
	if err != nil {
		return false, nil // gone: nothing to show
	}
	pdf, err := p.Files.Office.ToPDF(ctx, obj, ext)
	_ = obj.Close()
	var dial *net.OpError
	if errors.As(err, &dial) && dial.Op == "dial" {
		return false, err // the converter is not running
	}
	if err != nil {
		// Refused, timed out or broke off on this document: not tried again.
		if p.Log != nil {
			p.Log.InfoContext(ctx, "file preview not made", "file", uuid(file.ID).String(), "error", err)
		}
		return false, nil
	}
	if err := p.Files.Store.Put(ctx, previewKey(file.ID), bytes.NewReader(pdf), int64(len(pdf)), "application/pdf"); err != nil {
		return false, err
	}
	return true, nil
}
