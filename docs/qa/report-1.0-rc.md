# QA report: the 1.0 release candidate

The last round before 1.0, on `main` after the new interface (ADR 0073) and the features
added since the [full run of 2026-11-07](report-full-1.0.md): playbook runs, workflow
branches, list views, canvas templates and pages, canvases written together, AI in
canvases, files and workflows, AI agents, app surfaces, file previews, drafts on the server,
getting started, several servers in the desktop app, socket mode, OAuth 2.0 apps and
personal access tokens. It ran on a real stack (Cenacle ID, the chat server and the web app
as real processes, PostgreSQL, Valkey, Garage, Mailpit and OpenLDAP), the way the
[test plan](test-plan.md) does for a release. 2026-12-05.

## Result

No blocker or major finding is open. Four minor findings were fixed in this round. No
request answered with a server error.

## Findings

| #   | Where     | What happened                                                                                                                                                                                                            | Severity | Fixed in   |
| --- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------- | ---------- |
| 1   | Privacy   | `docs/privacy.md` still said no recording or transcript of a call is ever stored, and did not list meetings, the calendar address, out of office, search by meaning, captions, Office previews, tokens or DLP incidents. | minor    | this round |
| 2   | Interface | In the channel panel, a channel manager saw other members' names cut to a few letters by the role menu beside them.                                                                                                      | minor    | this round |
| 3   | Interface | A guest's app asked for the workspace's apps on every view and was refused each time, with an error in the browser console.                                                                                              | minor    | this round |
| 4   | Interface | The empty Threads view repeated the sentence its heading already says.                                                                                                                                                   | minor    | this round |

## What was done

- **The automated suites** on the commit of this round: `make lint test licenses build`,
  `make vuln`, the web app's end-to-end tests in both pointer sizes, Cenacle ID's end-to-end
  tests and gitleaks and trivy scans.
- **Every API operation added since the full run**, driven as realistic flows by three people
  (an administrator and two members) through the real server: 218 calls and checks, among
  them a personal token that reads but cannot write and stops at once when deleted; an
  OAuth app's authorization with PKCE, consent and code exchange; meetings with a private
  calendar address that stops when turned off; GIFs visible only to their owner; DLP rules
  that block and flag, with incidents that never repeat the matched text; a bot's message
  actions, link cards, pages and live cards (and a person who cannot change them); AI
  agents; AI on canvases and files only after the AI notice was accepted. A stand-in model
  and bot address on the host answered for AI and apps.
- **Two people writing one canvas at once** through the real server: each saw the other's
  text and cursor.
- **Every role, both languages and both themes walked through**: an administrator (English,
  light; Turkish, dark), a member (English, dark; Turkish, light), a member on a phone and a
  guest who joined through a guest link. Each visited every view, opened every menu of the
  shell, every tab of settings, channel settings and the system console, the quick switcher
  and the shortcuts; the screenshots were read and console errors, page errors and failed
  requests written down. A member who opens an administrator's address (compliance,
  federation) gets the error that says their role does not allow it, as intended.
- **The README screenshots** were taken again with the new interface.

## Not tested in this round

- Calls between browsers and the media server (tested in the
  [features round](report-1.0-features.md); the media server has not changed since).
- The desktop app on Windows: the installer and notifications are checked on a Windows
  machine before the tag.
- A real model server: AI and agents were driven by a stand-in that answers in the same API.
