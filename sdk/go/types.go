// SPDX-License-Identifier: Apache-2.0

// Package cenacle is the Go SDK for Cenacle bots: a client for the API (with a
// bot token) and handlers for what Cenacle sends to bots — slash commands,
// interactions (buttons, menus, dialogs, message actions, link cards and
// pages) and event subscriptions — with the signature checked.
package cenacle

// Attachment is a card under a message.
type Attachment struct {
	Title     string   `json:"title,omitempty"`
	TitleLink string   `json:"title_link,omitempty"`
	Text      string   `json:"text,omitempty"`
	Color     string   `json:"color,omitempty"` // neutral, info, success, warning, danger
	Fields    []Field  `json:"fields,omitempty"`
	Footer    string   `json:"footer,omitempty"`
	Actions   []Action `json:"actions,omitempty"`
}

// Field is a titled value on a card.
type Field struct {
	Title string `json:"title"`
	Value string `json:"value"`
	Short bool   `json:"short,omitempty"`
}

// Action is a button or a menu on a card.
type Action struct {
	ID      string   `json:"id"`
	Type    string   `json:"type"` // button, select
	Text    string   `json:"text"`
	Style   string   `json:"style,omitempty"` // default, primary, danger
	Value   string   `json:"value,omitempty"`
	Options []Option `json:"options,omitempty"`
}

// Option is a choice of a menu or a dialog's select.
type Option struct {
	Text  string `json:"text"`
	Value string `json:"value"`
}

// Dialog is a form a bot opens for a person.
type Dialog struct {
	Title       string    `json:"title"`
	SubmitLabel string    `json:"submit_label,omitempty"`
	State       string    `json:"state,omitempty"`
	Elements    []Element `json:"elements"`
}

// Element is a field of a dialog.
type Element struct {
	Name        string   `json:"name"`
	Label       string   `json:"label"`
	Type        string   `json:"type"` // text, textarea, select, checkbox, date
	Placeholder string   `json:"placeholder,omitempty"`
	Help        string   `json:"help,omitempty"`
	Optional    bool     `json:"optional,omitempty"`
	Value       string   `json:"value,omitempty"`
	MaxLength   int      `json:"max_length,omitempty"`
	Options     []Option `json:"options,omitempty"`
}

// Person and Channel name who and where.
type Person struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// Channel is where something happened.
type Channel struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// Command is a slash command someone ran.
type Command struct {
	Command     string `json:"command"`
	Text        string `json:"text"`
	UserID      string `json:"user_id"`
	UserName    string `json:"user_name"`
	ChannelID   string `json:"channel_id"`
	ChannelName string `json:"channel_name"`
	WorkspaceID string `json:"workspace_id"`
}

// CommandResponse answers a command: ephemeral (only the caller sees it, the
// default) or in_channel (posted as the bot), or a dialog.
type CommandResponse struct {
	ResponseType string       `json:"response_type,omitempty"`
	Text         string       `json:"text,omitempty"`
	Attachments  []Attachment `json:"attachments,omitempty"`
	Dialog       *Dialog      `json:"dialog,omitempty"`
}

// Interaction is what the bot's interactions address receives; Type says
// which:
//   - "action": a button pressed or a menu option chosen on the bot's message;
//   - "dialog_submission": a dialog submitted;
//   - "message_action": one of the bot's message actions used (Message is set);
//   - "link_shared": a link to a domain the bot claims (URL is set; answer
//     with Attachments, cards without buttons, within 5 seconds);
//   - "view_open": the bot's home ("home") or a channel tab ("tab") opened
//     (answer with View);
//   - "view_action": a button or menu on such a page (ViewID is set).
type Interaction struct {
	Type        string         `json:"type"`
	ActionID    string         `json:"action_id,omitempty"`
	Value       string         `json:"value,omitempty"`
	Attachment  int            `json:"attachment,omitempty"`
	DialogID    string         `json:"dialog_id,omitempty"`
	Values      map[string]any `json:"values,omitempty"`
	State       string         `json:"state,omitempty"`
	MessageID   string         `json:"message_id,omitempty"`
	Message     *ActionMessage `json:"message,omitempty"`
	URL         string         `json:"url,omitempty"`
	Context     string         `json:"context,omitempty"`
	ViewID      string         `json:"view_id,omitempty"`
	TabID       string         `json:"tab_id,omitempty"`
	User        Person         `json:"user"`
	Channel     Channel        `json:"channel"`
	WorkspaceID string         `json:"workspace_id"`
}

// ActionMessage is the message a message action was used on.
type ActionMessage struct {
	ID        string   `json:"id"`
	Text      string   `json:"text"`
	Author    Person   `json:"author"`
	CreatedAt string   `json:"created_at"`
	RootID    string   `json:"root_id,omitempty"`
	Files     []string `json:"files"`
}

// InteractionResponse answers an interaction: a note for the person, a new
// text or cards for the bot's own message, a dialog to open, a dialog's
// errors, cards for a link, or a page.
type InteractionResponse struct {
	Text        string            `json:"text,omitempty"`
	Update      *Update           `json:"update,omitempty"`
	Dialog      *Dialog           `json:"dialog,omitempty"`
	Errors      map[string]string `json:"errors,omitempty"`
	Attachments []Attachment      `json:"attachments,omitempty"`
	View        *View             `json:"view,omitempty"`
}

// View is a page of the bot: Markdown text and up to 10 cards, whose buttons
// and menus come back as "view_action".
type View struct {
	Text        string       `json:"text,omitempty"`
	Attachments []Attachment `json:"attachments,omitempty"`
}

// Update replaces a message's text, cards or both (nil: unchanged).
type Update struct {
	Text        *string       `json:"text,omitempty"`
	Attachments *[]Attachment `json:"attachments,omitempty"`
}

// Event is a delivery of an event subscription.
type Event struct {
	ID        string         `json:"id"`
	Type      string         `json:"type"`
	CreatedAt string         `json:"created_at"`
	Data      map[string]any `json:"data"`
}

// Message is a message as the API returns it (the fields bots use most).
type Message struct {
	ID          string       `json:"id"`
	ChannelID   string       `json:"channel_id"`
	Body        string       `json:"body"`
	CreatedAt   string       `json:"created_at"`
	Attachments []Attachment `json:"attachments"`
}
