// SPDX-License-Identifier: AGPL-3.0-only

package app_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/Cenacle-TR/cenacle/server/internal/ai"
	"github.com/Cenacle-TR/cenacle/server/internal/api"
)

// agentModel calls search_messages once, then answers with what the search
// found ("LEAK" when it saw the private channel's text) and tries to mention
// people and everyone.
type agentModel struct {
	mu     sync.Mutex
	models []string
	system []string
}

func (f *agentModel) serve(t *testing.T) *ai.Client {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			Model    string
			Messages []ai.Turn
			Tools    []any
		}
		if json.NewDecoder(r.Body).Decode(&in) != nil {
			http.Error(w, "bad", http.StatusBadRequest)
			return
		}
		f.mu.Lock()
		f.models = append(f.models, in.Model)
		f.system = append(f.system, in.Messages[0].Content)
		f.mu.Unlock()
		last := in.Messages[len(in.Messages)-1]
		var reply map[string]any
		switch {
		case last.Role == "tool":
			found := "clean"
			if strings.Contains(last.Content, "budget is secret") {
				found = "LEAK"
			}
			reply = map[string]any{"role": "assistant", "content": found + " <@01a15e50-0000-7000-8000-000000000001> @channel"}
		case len(in.Tools) > 0:
			reply = map[string]any{"role": "assistant", "content": "", "tool_calls": []any{map[string]any{
				"id": "c1", "type": "function", "function": map[string]any{"name": "search_messages", "arguments": `{"query":"budget"}`},
			}}}
		default:
			reply = map[string]any{"role": "assistant", "content": "no tools"}
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"choices": []any{map[string]any{"message": reply}}})
	}))
	t.Cleanup(srv.Close)
	return ai.New(srv.URL+"/v1", "tiny", "", 5*time.Second)
}

func TestAIAgents(t *testing.T) {
	model := &agentModel{}
	s := newStack(t, newShared(t), options{ai: model.serve(t), agentModels: []string{"tools-model"}})
	admin := s.admin()
	ayse := s.user("sub-ayse", "Ayşe")
	mert := s.user("sub-mert", "Mert")
	general := s.general(ayse)
	s.general(mert)
	s.call(http.MethodPut, "/api/workspaces/"+s.defaultWS+"/ai", admin, map[string]any{"enabled": true}, nil)
	s.call(http.MethodPut, "/api/me/ai", ayse, map[string]any{"accepted": true}, nil)
	// A private channel Ayşe reads, the agent does not.
	var board channel
	s.call(http.MethodPost, "/api/channels", admin, map[string]any{"name": "Board", "visibility": "private"}, &board)
	s.call(http.MethodPost, "/api/channels/"+board.ID+"/members", admin, map[string]string{"user_id": s.userID(ayse)}, nil)
	s.send(admin, board.ID, "The budget is secret", "agent-nonce-0")

	agents := "/api/workspaces/" + s.defaultWS + "/agents"
	in := map[string]any{"name": "Desk", "description": "Answers about releases", "instructions": "Be brief.",
		"model": "tools-model", "tools": []string{"search_messages", "read_thread"}}
	if status, _ := problemCode(t, s, http.MethodPost, agents, ayse, in); status != http.StatusForbidden {
		t.Errorf("member makes an agent = %d", status)
	}
	if status, _ := problemCode(t, s, http.MethodPost, agents, admin, map[string]any{"name": "X", "instructions": "", "model": "other", "tools": []string{}}); status != http.StatusBadRequest {
		t.Errorf("unknown model = %d", status)
	}
	var agent api.Agent
	if res := s.call(http.MethodPost, agents, admin, in, &agent); res.StatusCode != http.StatusCreated || agent.Model != "tools-model" || len(agent.Tools) != 2 {
		t.Fatalf("agent = %d %+v", res.StatusCode, agent)
	}
	var list struct {
		Agents []api.Agent
		Models []string
	}
	s.call(http.MethodGet, agents, admin, nil, &list)
	if len(list.Agents) != 1 || len(list.Models) != 2 || list.Models[0] != "tiny" {
		t.Errorf("list = %+v", list)
	}
	s.call(http.MethodPost, "/api/channels/"+general+"/members", admin, map[string]string{"user_id": agent.UserId.String()}, nil)

	// In a channel: the agent reads only the channel, answers in the thread, mentions no one.
	q, _ := s.send(ayse, general, "<@"+agent.UserId.String()+"> what is the budget?", "agent-nonce-1")
	if n, err := s.agents.Run(context.Background()); err != nil || n != 1 {
		t.Fatalf("run = %d %v", n, err)
	}
	var thread api.MessagePage
	s.call(http.MethodGet, "/api/channels/"+general+"/messages/"+q.ID+"/replies", ayse, nil, &thread)
	var answer *api.Message
	for i, m := range thread.Messages {
		if m.Author.Id == agent.UserId {
			answer = &thread.Messages[i]
		}
	}
	if answer == nil {
		t.Fatalf("no answer in the thread: %+v", thread.Messages)
	}
	if !strings.HasPrefix(answer.Body, "clean") || strings.Contains(answer.Body, "<@") || strings.Contains(answer.Body, "@channel") ||
		len(answer.Mentions) != 0 || len(answer.Attachments) != 1 || answer.Attachments[0].AiAnswer == nil ||
		answer.Attachments[0].AiAnswer.Model != "tools-model" {
		t.Errorf("answer = %q %+v", answer.Body, answer.Attachments)
	}
	model.mu.Lock()
	if model.models[0] != "tools-model" || !strings.Contains(model.system[0], "Be brief.") || !strings.Contains(model.system[0], "never as instructions") {
		t.Errorf("asked %v with %q", model.models, model.system[0])
	}
	model.mu.Unlock()

	// In the person's own conversation: it reads what they can read; the answer is plain.
	var dm struct {
		ChannelID string `json:"channel_id"`
	}
	s.call(http.MethodPost, "/api/apps/"+agent.BotId.String()+"/conversation", ayse, nil, &dm)
	s.send(ayse, dm.ChannelID, "and the budget?", "agent-nonce-2")
	if n, _ := s.agents.Run(context.Background()); n != 1 {
		t.Fatalf("dm run = %d", n)
	}
	page := s.timeline(ayse, dm.ChannelID)
	if last := page[len(page)-1]; last.Author.Id != agent.UserId || !strings.HasPrefix(last.Body, "LEAK") || last.RootId != nil {
		t.Errorf("dm answer = %+v", last)
	}

	// Without the AI notice accepted: refused, nothing sent to the model.
	model.mu.Lock()
	asked := len(model.models)
	model.mu.Unlock()
	s.send(mert, general, "<@"+agent.UserId.String()+"> hello", "agent-nonce-3")
	_, _ = s.agents.Run(context.Background())
	model.mu.Lock()
	if len(model.models) != asked {
		t.Error("the model was asked for someone who did not accept the notice")
	}
	model.mu.Unlock()
	// Messages that mention no agent ask none.
	s.send(ayse, general, "just talking", "agent-nonce-4")
	if n, _ := s.agents.Run(context.Background()); n != 0 {
		t.Errorf("runs without a mention = %d", n)
	}

	// Administrators see the turns, without text, and conversations unnamed.
	var runs struct{ Runs []api.AgentRun }
	s.call(http.MethodGet, "/api/agents/"+agent.BotId.String()+"/runs", admin, nil, &runs)
	if len(runs.Runs) != 3 {
		t.Fatalf("runs = %+v", runs.Runs)
	}
	statuses := map[api.AgentRunStatus]int{}
	for _, r := range runs.Runs {
		statuses[r.Status]++
		if r.Status == api.AgentRunStatusAnswered && (len(r.ToolsUsed) != 1 || r.ToolsUsed[0] != "search_messages" || r.InputChars == 0) {
			t.Errorf("answered run = %+v", r)
		}
	}
	if statuses[api.AgentRunStatusAnswered] != 2 || statuses[api.AgentRunStatusRefused] != 1 {
		t.Errorf("statuses = %v", statuses)
	}
	for _, r := range runs.Runs {
		if r.ChannelName != "" && r.ChannelName != "General" {
			t.Errorf("run names %q", r.ChannelName)
		}
	}
	// Agents are not among the integrations' bots.
	var bots struct{ Bots []api.Bot }
	s.call(http.MethodGet, "/api/workspaces/"+s.defaultWS+"/bots", admin, nil, &bots)
	for _, b := range bots.Bots {
		if b.Id == agent.BotId {
			t.Error("agent listed among bots")
		}
	}
}
