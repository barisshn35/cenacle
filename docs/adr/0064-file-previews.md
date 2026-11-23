# ADR 0064: Previews of PDF, Office, video and audio files

Status: accepted (2026-11-23).

## Context

Files other than images were shown as a card with a name and a download button
(`web/src/app/chat/message-files.tsx`). Only voice messages and clips recorded in the app
played in the message. A PDF opened in a new browser tab, outside the app, and Word, Excel
and PowerPoint files could only be downloaded.

## Decision

- **Video and audio play in the message**, in the browser's own player, for the types the
  server already sends to be shown (`video/mp4`, `video/webm`, `audio/mpeg`, `audio/ogg`,
  `audio/wav`, `audio/webm`, `audio/mp4`; `inlineTypes` in `server/internal/chat/files.go`).
  A file the browser cannot play stays a card. No new library.
- **PDFs open in the app** with pdf.js (`pdfjs-dist`, Apache-2.0, Mozilla), loaded only
  when a preview opens. Pages are drawn on canvases in pdf.js's worker as they come near
  the view and let go when far from it, with a text layer to select, copy and read aloud.
  Nothing in a PDF runs: pdf.js has no `eval` since version 5, scripting, XFA forms and
  WebAssembly decoders are not used, and images are capped at 25 megapixels. The file is
  fetched from the app's own origin like any download (ranges, the same access checks).
- **Office and OpenDocument files are converted to PDF on the server**, once, when the
  installation runs a converter: Gotenberg (MIT) with LibreOffice (MPL-2.0), in its own
  container, pinned by digest (`deploy/compose/office-previews.yml`,
  `install.sh --office-previews`, `CENACLE_OFFICE_PREVIEW_URL`). It is an optional service
  like virus scanning and live captions: LibreOffice is about 1.3 GB and up to 1.5 GB of
  memory, too much for every installation, and it is a large parser of untrusted documents
  that belongs in a separate process.
  - Converted: `.doc .docx .xls .xlsx .ppt .pptx .odt .ods .odp .rtf` up to 50 MB, never
    encrypted files. Uploads mark them `preview_state = 'pending'` (migration 00090) and the
    `make_file_previews` job sends them one at a time; the PDF (at most 64 MB, checked to
    be one) is stored as `previews/<file id>` beside the file and served at
    `GET /api/files/{id}/preview` with the same access checks and headers as the file.
    `FileInfo.has_preview` says it exists.
  - A file is tried once: it is marked before the conversion, so a document that crashes,
    hangs or is refused gets no preview and is not tried again. Only a converter that
    cannot be reached leaves files waiting.
  - The converter takes nothing but documents: it reaches nothing (internal network, no
    internet, `--libreoffice-deny-private-ips` and `--libreoffice-deny-public-ips`), macros
    do not run (Gotenberg's default), its URL-fetching, webhook and PDF-processing routes
    are off, LibreOffice is restarted past 1 GB, and the container is read-only, without
    capabilities, with CPU, memory and process limits. The server sends each document
    under a fixed name with only its extension.
  - Files uploaded before the converter was added get no preview.
- **Previews go with their files**: deleting an unsent upload, the clean-up of files of
  deleted or expired messages and spillage handling remove the preview too, also while a
  conversion is finishing.

## Consequences

- PDFs, video and audio need nothing from operators. Office previews are a choice per
  installation; the privacy page lists the PDF copies they keep.
- The web app grows by about 1.8 MB (pdf.js and its worker), downloaded only by people who
  open a preview.
- What LibreOffice draws is close to, not the same as, what Office draws; downloading keeps
  the original.
- Not done: previews of files in encrypted channels (the server cannot read them), and
  CMaps and standard font data for PDFs without embedded fonts (pdf.js falls back to system
  fonts).
