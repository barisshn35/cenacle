// SPDX-License-Identifier: AGPL-3.0-only

package app_test

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/Cenacle-TR/cenacle/server/internal/api"
	"github.com/Cenacle-TR/cenacle/server/internal/chat"
	"github.com/Cenacle-TR/cenacle/server/internal/store"
)

// AI in canvases, files and workflows (ADR 0067).
func TestAIInDocuments(t *testing.T) {
	model := &fakeModel{}
	s := newStack(t, newShared(t), options{ai: model.serve(t), files: true})
	admin := s.admin()
	ayse := s.user("sub-ayse", "Ayşe")
	mert := s.user("sub-mert", "Mert")
	general := s.general(ayse)
	s.general(mert)
	s.call(http.MethodPut, "/api/workspaces/"+s.defaultWS+"/ai", admin, map[string]any{"enabled": true}, nil)
	s.call(http.MethodPut, "/api/me/ai", ayse, map[string]any{"accepted": true}, nil)
	asked := func() int {
		model.mu.Lock()
		defer model.mu.Unlock()
		return len(model.asked)
	}

	// Canvases: summary and questions from the saved text, drafts for editors.
	var tab api.Tab
	s.call(http.MethodPost, "/api/channels/"+general+"/tabs", ayse, map[string]any{"kind": "canvas", "title": "Roadmap"}, &tab)
	canvas := "/api/canvases/" + tab.CanvasId.String()
	if status, _ := problemCode(t, s, http.MethodPost, canvas+"/ai", ayse, map[string]any{"action": "summarize"}); status != http.StatusBadRequest {
		t.Errorf("summary of an empty canvas = %d", status)
	}
	var cv api.Canvas
	s.call(http.MethodPost, canvas+"/editing", ayse, nil, &cv)
	s.call(http.MethodPut, canvas, ayse, map[string]any{"body": "# Plan\n\nThe desktop app ships in the third quarter.", "version": cv.Version}, nil)
	var answer api.AIAnswer
	if res := s.call(http.MethodPost, canvas+"/ai", ayse, map[string]any{"action": "summarize", "language": "en"}, &answer); res.StatusCode != http.StatusOK ||
		!strings.HasPrefix(answer.Text, "- summary of") || answer.Partial == nil || *answer.Partial {
		t.Fatalf("canvas summary = %d %+v", res.StatusCode, answer)
	}
	if in := model.last(); !strings.Contains(in, `"Roadmap"`) || !strings.Contains(in, "third quarter") {
		t.Errorf("model asked %q", in)
	}
	if status, _ := problemCode(t, s, http.MethodPost, canvas+"/ai", ayse, map[string]any{"action": "ask"}); status != http.StatusBadRequest {
		t.Errorf("ask without a question = %d", status)
	}
	s.call(http.MethodPost, canvas+"/ai", ayse, map[string]any{"action": "ask", "question": "When does the desktop app ship?"}, &answer)
	if in := model.last(); !strings.Contains(in, "Question: When does the desktop app ship?") {
		t.Errorf("question asked as %q", in)
	}
	s.call(http.MethodPost, canvas+"/ai", ayse, map[string]any{"action": "write", "question": "A risks section", "text": "# Plan\n\nUnsaved line"}, &answer)
	if in := model.last(); !strings.Contains(in, "Unsaved line") || !strings.Contains(in, "What to write: A risks section") {
		t.Errorf("draft asked as %q", in)
	}
	// Mert has not accepted the notice: nothing reaches the model.
	before := asked()
	if status, code := problemCode(t, s, http.MethodPost, canvas+"/ai", mert, map[string]any{"action": "summarize"}); status != http.StatusForbidden || code != chat.CodeAIConsent {
		t.Errorf("summary without consent = %d %s", status, code)
	}
	if asked() != before {
		t.Error("the model was asked for someone who did not accept the notice")
	}
	// A long canvas is summarized in parts, then together.
	s.call(http.MethodPost, canvas+"/editing", ayse, nil, &cv)
	s.call(http.MethodGet, canvas, ayse, nil, &cv)
	long := strings.Repeat("A line of the long plan.\n", 2000) // 50,000 characters
	if res := s.call(http.MethodPut, canvas, ayse, map[string]any{"body": long, "version": cv.Version}, nil); res.StatusCode != http.StatusOK {
		t.Fatalf("save long canvas = %d", res.StatusCode)
	}
	before = asked()
	s.call(http.MethodPost, canvas+"/ai", ayse, map[string]any{"action": "summarize"}, &answer)
	if n := asked() - before; n != 4 || answer.Partial == nil || *answer.Partial {
		t.Errorf("long canvas: %d requests, partial %v", n, answer.Partial)
	}

	// Files: from the text read for search, once it was read.
	doc := s.uploadFile(ayse, general, "minutes.txt", "text/plain", []byte("Budget meeting on Thursday.\nAgenda: olive oil prices."))
	blob := s.uploadFile(ayse, general, "data.bin", "application/octet-stream", []byte{0, 1, 2, 3})
	s.call(http.MethodPost, "/api/channels/"+general+"/messages", ayse, map[string]any{
		"body": "", "nonce": "aidoc-nonce-1", "file_ids": []string{doc.ID, blob.ID},
	}, nil)
	file := "/api/files/" + doc.ID + "/ai"
	if status, code := problemCode(t, s, http.MethodPost, file, ayse, map[string]any{"action": "summarize"}); status != http.StatusConflict || code != chat.CodeFileTextPending {
		t.Errorf("summary before reading = %d %s", status, code)
	}
	reader := &chat.FileTextReader{Queries: store.New(s.pool), Files: s.bg.Files}
	if _, err := reader.Run(context.Background()); err != nil {
		t.Fatal(err)
	}
	if res := s.call(http.MethodPost, file, ayse, map[string]any{"action": "summarize"}, &answer); res.StatusCode != http.StatusOK {
		t.Fatalf("file summary = %d", res.StatusCode)
	}
	if in := model.last(); !strings.Contains(in, `"minutes.txt"`) || !strings.Contains(in, "olive oil") {
		t.Errorf("model asked %q", in)
	}
	if status, code := problemCode(t, s, http.MethodPost, "/api/files/"+blob.ID+"/ai", ayse, map[string]any{"action": "summarize"}); status != http.StatusUnprocessableEntity || code != chat.CodeFileNoText {
		t.Errorf("summary of a file without text = %d %s", status, code)
	}

	// Workflows: an AI step's answer is a variable of the later steps.
	path := "/api/workspaces/" + s.defaultWS + "/workflows"
	ai := map[string]any{"id": "brief", "kind": "ai", "text": "Greet {{trigger.user_name}}"}
	steps := []any{ai, map[string]any{"id": "post", "kind": "message", "text": "Brief: {{ai.brief}}"}}
	tooMany := []any{ai, map[string]any{"id": "b", "kind": "ai", "text": "x"}, map[string]any{"id": "c", "kind": "ai", "text": "x"}, map[string]any{"id": "d", "kind": "ai", "text": "x"}}
	if status, _ := problemCode(t, s, http.MethodPost, path, admin, map[string]any{"name": "W", "trigger": map[string]any{"kind": "manual"}, "steps": tooMany}); status != http.StatusBadRequest {
		t.Errorf("four AI steps = %d", status)
	}
	var wf api.Workflow
	if res := s.call(http.MethodPost, path, admin, map[string]any{"name": "Greeter", "trigger": map[string]any{"kind": "manual"}, "steps": steps}, &wf); res.StatusCode != http.StatusCreated {
		t.Fatalf("create = %d", res.StatusCode)
	}
	s.call(http.MethodPost, "/api/workflows/"+wf.Id.String()+"/runs", ayse, map[string]any{"channel_id": general}, nil)
	s.runWorkflows()
	if model.last() != "Greet Ayşe" || s.botMessages("Brief: - summary of Greet Ayşe") != 1 {
		t.Errorf("model asked %q; posted %d", model.last(), s.botMessages("Brief: - summary of"))
	}
	// Mert has not accepted the notice: his run fails before the model.
	before = asked()
	s.call(http.MethodPost, "/api/workflows/"+wf.Id.String()+"/runs", mert, map[string]any{"channel_id": general}, nil)
	s.runWorkflows()
	var runs struct{ Runs []api.WorkflowRun }
	s.call(http.MethodGet, "/api/workflows/"+wf.Id.String()+"/runs", admin, nil, &runs)
	if asked() != before || len(runs.Runs) != 2 || runs.Runs[0].Status != api.WorkflowRunStatusFailed ||
		!strings.Contains(runs.Runs[0].Error, "AI notice") {
		t.Errorf("runs = %+v", runs.Runs)
	}
	// The requests are counted by kind, without their text.
	if n := s.count(`SELECT count(DISTINCT kind) FROM ai_requests WHERE kind IN ('canvas', 'file', 'workflow')`); n != 3 {
		t.Errorf("request kinds = %d", n)
	}
}
