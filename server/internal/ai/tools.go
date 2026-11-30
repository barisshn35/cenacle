// SPDX-License-Identifier: AGPL-3.0-only

package ai

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
)

// Turn is a message of a conversation with tools (the OpenAI-compatible
// chat completions API): the system's, the user's, the model's (perhaps
// asking for tools), or a tool's answer.
type Turn struct {
	Role       string     `json:"role"`
	Content    string     `json:"content"`
	ToolCalls  []ToolCall `json:"tool_calls,omitempty"`
	ToolCallID string     `json:"tool_call_id,omitempty"`
}

// ToolCall is the model asking for a tool with JSON arguments.
type ToolCall struct {
	ID       string `json:"id"`
	Type     string `json:"type"`
	Function struct {
		Name      string `json:"name"`
		Arguments string `json:"arguments"`
	} `json:"function"`
}

// Tool is a function the model may call; Parameters is a JSON schema.
type Tool struct {
	Name        string
	Description string
	Parameters  map[string]any
}

// maxToolCalls bounds the tools a model may ask for in one answer.
const maxToolCalls = 8

// Chat asks a model (model, or the client's when empty) to continue a
// conversation, offering tools; the answer is text or tool calls.
func (c *Client) Chat(ctx context.Context, model string, turns []Turn, tools []Tool) (Turn, error) {
	if model == "" {
		model = c.Model
	}
	req := map[string]any{
		"model":       model,
		"messages":    turns,
		"temperature": 0.2,
		"max_tokens":  maxTokens,
		"stream":      false,
	}
	if len(tools) > 0 {
		defs := make([]map[string]any, 0, len(tools))
		for _, t := range tools {
			defs = append(defs, map[string]any{"type": "function", "function": map[string]any{
				"name": t.Name, "description": t.Description, "parameters": t.Parameters,
			}})
		}
		req["tools"] = defs
	}
	body, _ := json.Marshal(req)
	hr, err := http.NewRequestWithContext(ctx, http.MethodPost, c.URL+"/chat/completions", bytes.NewReader(body))
	if err != nil {
		return Turn{}, err
	}
	hr.Header.Set("Content-Type", "application/json")
	hr.Header.Set("User-Agent", "Cenacle")
	if c.APIKey != "" {
		hr.Header.Set("Authorization", "Bearer "+c.APIKey)
	}
	res, err := c.HTTP.Do(hr)
	if err != nil {
		return Turn{}, fmt.Errorf("%w: %w", ErrModel, err)
	}
	defer func() { _ = res.Body.Close() }()
	raw, err := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	if err != nil {
		return Turn{}, fmt.Errorf("%w: %w", ErrModel, err)
	}
	if res.StatusCode != http.StatusOK {
		return Turn{}, fmt.Errorf("%w: status %d", ErrModel, res.StatusCode)
	}
	var out struct {
		Choices []struct {
			Message Turn `json:"message"`
		} `json:"choices"`
	}
	if err := json.Unmarshal(raw, &out); err != nil || len(out.Choices) == 0 {
		return Turn{}, fmt.Errorf("%w: no answer", ErrModel)
	}
	t := out.Choices[0].Message
	t.Role = "assistant"
	t.Content = strings.TrimSpace(t.Content)
	if len(t.ToolCalls) > maxToolCalls {
		return Turn{}, fmt.Errorf("%w: too many tool calls", ErrModel)
	}
	for i := range t.ToolCalls {
		t.ToolCalls[i].Type = "function"
	}
	return t, nil
}
