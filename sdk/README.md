# Cenacle bot SDKs

Libraries for bots that talk to Cenacle from their own process: a client for the API (with
a bot token, `cnb_…`) and handlers for what Cenacle sends to bots — slash commands,
interactions (buttons, menus, dialogs, message actions, link cards and pages) and event
subscriptions — with the signature checked. They use only their language's standard library. The protocol they wrap is in
[docs/integrations](../docs/integrations/README.md).

Unlike the server (AGPL-3.0), the SDKs are under the **Apache License 2.0** ([LICENSE](LICENSE)),
so bots of any license can use them.

## Go

```sh
go get github.com/Cenacle-TR/cenacle/sdk/go@v1.0.0
```

Each Cenacle release `vX.Y.Z` has the Go SDK as `sdk/go/vX.Y.Z` (from 1.0.0 on), so pick the
version of your server; `@latest` takes the newest.

```go
import cenacle "github.com/Cenacle-TR/cenacle/sdk/go"

client := &cenacle.Client{BaseURL: "https://chat.example.com", Token: os.Getenv("CENACLE_TOKEN")}

http.Handle("/interaction", cenacle.InteractionHandler(os.Getenv("CENACLE_SECRET"),
	func(ctx context.Context, in cenacle.Interaction) (cenacle.InteractionResponse, error) {
		if in.Type == "action" && in.ActionID == "approve" {
			text := "Approved by " + in.User.Name
			return cenacle.InteractionResponse{Update: &cenacle.Update{Text: &text}}, nil
		}
		return cenacle.InteractionResponse{}, nil
	}))

_, err := client.PostMessage(ctx, channelID, cenacle.Post{
	Attachments: []cenacle.Attachment{{
		Title:   "Release 1.4",
		Actions: []cenacle.Action{{ID: "approve", Type: "button", Text: "Approve", Style: "primary"}},
	}},
})
```

`CommandHandler` and `EventHandler` work the same way; `Verify` and `Sign` check and
make signatures.

The same handler receives the app surfaces of [ADR 0065](../docs/adr/0065-app-surfaces.md):

```go
switch in.Type {
case "message_action": // in.Message is the message someone sent to the bot
	return cenacle.InteractionResponse{Text: "Ticket made from " + in.Message.Author.Name + "'s message."}, nil
case "link_shared": // in.URL is on a domain the bot claims; answer within 5 seconds
	return cenacle.InteractionResponse{Attachments: []cenacle.Attachment{{Title: "PROJ-7 · Open"}}}, nil
case "view_open", "view_action": // the bot's home (in.Context "home") or a channel tab ("tab")
	return cenacle.InteractionResponse{View: &cenacle.View{Text: "**3** open tickets"}}, nil
}
```

## Python

```sh
pip install "git+https://github.com/Cenacle-TR/cenacle@v1.0.0#subdirectory=sdk/python"
```

```python
import os
from wsgiref.simple_server import make_server
import cenacle_bot

client = cenacle_bot.Client("https://chat.example.com", os.environ["CENACLE_TOKEN"])

def on_interaction(req):
    if req["type"] == "action" and req["action_id"] == "approve":
        return {"update": {"text": "Approved by " + req["user"]["name"]}}
    if req["type"] == "dialog_submission" and not req["values"].get("reason"):
        return {"errors": {"reason": "Say why."}}
    if req["type"] == "link_shared":
        return {"attachments": [{"title": "PROJ-7 · Open"}]}
    if req["type"] in ("view_open", "view_action"):
        return {"view": {"text": "**3** open tickets"}}
    return {}

app = cenacle_bot.app(os.environ["CENACLE_SECRET"], on_interaction=on_interaction)
make_server("", 8080, app).serve_forever()  # POST /command, /interaction, /event
```

Any WSGI server (gunicorn, uWSGI) can serve `app` behind TLS.
