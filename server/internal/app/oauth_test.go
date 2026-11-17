// SPDX-License-Identifier: AGPL-3.0-only

package app_test

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"strings"
	"testing"

	"github.com/Cenacle-TR/cenacle/server/internal/auth"
)

// oauthForm posts a form to an OAuth endpoint, with the app's credentials in
// HTTP Basic when secret is set.
func oauthForm(t *testing.T, s *stack, path, clientID, secret string, form url.Values) (int, map[string]any) {
	t.Helper()
	if secret == "" {
		form.Set("client_id", clientID)
	}
	req, _ := http.NewRequest(http.MethodPost, s.srv.URL+path, strings.NewReader(form.Encode()))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	if secret != "" {
		req.SetBasicAuth(url.QueryEscape(clientID), url.QueryEscape(secret))
	}
	res, err := s.client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = res.Body.Close() }()
	out := map[string]any{}
	raw, _ := io.ReadAll(res.Body)
	_ = json.Unmarshal(raw, &out)
	return res.StatusCode, out
}

// authorize opens the authorization address and returns where it sends the browser.
func authorize(t *testing.T, s *stack, q url.Values) *url.URL {
	t.Helper()
	c := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := c.Get(s.srv.URL + "/api/oauth/authorize?" + q.Encode())
	if err != nil {
		t.Fatal(err)
	}
	_ = res.Body.Close()
	if res.StatusCode != http.StatusSeeOther {
		t.Fatalf("authorize = %d", res.StatusCode)
	}
	loc, _ := url.Parse(res.Header.Get("Location"))
	return loc
}

func pkce(verifier string) string {
	sum := sha256.Sum256([]byte(verifier))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

// OAuth 2.0 apps (ADR 0061): authorization code with PKCE, a consent the
// person gives, rotating refresh tokens and tokens that act as the person.
func TestOAuthApps(t *testing.T) {
	s := newStack(t, newShared(t), options{})
	admin := s.admin()
	ayse := s.user("oa-a", "Ayşe")
	general := s.general(ayse)
	const back = "https://app.example/callback"

	var app struct {
		ID           string `json:"id"`
		ClientSecret string `json:"client_secret"`
	}
	if res := s.call(http.MethodPost, "/api/admin/oauth-apps", admin, map[string]any{
		"name": "Release board", "redirect_uris": []string{back}, "scopes": []string{"read", "write"}, "confidential": true,
	}, &app); res.StatusCode != http.StatusCreated || !strings.HasPrefix(app.ClientSecret, auth.OAuthSecretPrefix) {
		t.Fatalf("register = %d", res.StatusCode)
	}
	for _, bad := range []string{"http://app.example/cb", "javascript:alert(1)", "https://app.example/cb#x"} {
		if status, _ := problemCode(t, s, http.MethodPost, "/api/admin/oauth-apps", admin, map[string]any{
			"name": "Bad", "redirect_uris": []string{bad}, "scopes": []string{"read"}, "confidential": true,
		}); status != http.StatusBadRequest {
			t.Errorf("redirect %s = %d", bad, status)
		}
	}
	if status, _ := problemCode(t, s, http.MethodGet, "/api/admin/oauth-apps", ayse, nil); status != http.StatusForbidden {
		t.Errorf("a member lists apps = %d", status)
	}

	verifier := strings.Repeat("v", 50)
	ask := func(extra url.Values) url.Values {
		q := url.Values{"client_id": {app.ID}, "redirect_uri": {back}, "response_type": {"code"}, "scope": {"read write"},
			"state": {"xyz"}, "code_challenge": {pkce(verifier)}, "code_challenge_method": {"S256"}}
		for k, v := range extra {
			q[k] = v
		}
		return q
	}

	// Unknown apps and foreign addresses never get a redirect to them.
	if loc := authorize(t, s, ask(url.Values{"client_id": {"00000000-0000-0000-0000-000000000000"}})); loc.Path != "/oauth/consent" || loc.Query().Get("error") != "unknown_app" {
		t.Errorf("unknown app → %s", loc)
	}
	if loc := authorize(t, s, ask(url.Values{"redirect_uri": {"https://evil.example/cb"}})); loc.Path != "/oauth/consent" || loc.Query().Get("error") != "bad_redirect" {
		t.Errorf("foreign redirect → %s", loc)
	}
	// Other mistakes go back to the app.
	if loc := authorize(t, s, ask(url.Values{"code_challenge_method": {"plain"}})); loc.Host != "app.example" || loc.Query().Get("error") != "invalid_request" || loc.Query().Get("state") != "xyz" {
		t.Errorf("no S256 → %s", loc)
	}

	consent := func() string {
		loc := authorize(t, s, ask(nil))
		if loc.Path != "/oauth/consent" || loc.Query().Get("request") == "" {
			t.Fatalf("authorize → %s", loc)
		}
		return loc.Query().Get("request")
	}
	answer := func(req string, approve bool) url.Values {
		var out struct {
			RedirectTo string `json:"redirect_to"`
		}
		if res := s.call(http.MethodPost, "/api/oauth/requests/"+req, ayse, map[string]bool{"approve": approve}, &out); res.StatusCode != http.StatusOK {
			t.Fatalf("answer = %d", res.StatusCode)
		}
		u, _ := url.Parse(out.RedirectTo)
		if u.Host != "app.example" || u.Query().Get("state") != "xyz" || u.Query().Get("iss") == "" {
			t.Fatalf("back to %s", u)
		}
		return u.Query()
	}

	req := consent()
	var shown struct {
		App struct {
			Name string `json:"name"`
		} `json:"app"`
		Scopes []string `json:"scopes"`
	}
	if res := s.call(http.MethodGet, "/api/oauth/requests/"+req, ayse, nil, &shown); res.StatusCode != http.StatusOK || shown.App.Name != "Release board" || len(shown.Scopes) != 2 {
		t.Fatalf("consent = %d %+v", res.StatusCode, shown)
	}
	if got := answer(consent(), false); got.Get("error") != "access_denied" {
		t.Errorf("refused → %v", got)
	}
	code := answer(req, true).Get("code")
	if status, _ := problemCode(t, s, http.MethodPost, "/api/oauth/requests/"+req, ayse, map[string]bool{"approve": true}); status != http.StatusNotFound {
		t.Errorf("answered twice = %d", status)
	}

	exchange := url.Values{"grant_type": {"authorization_code"}, "code": {code}, "redirect_uri": {back}, "code_verifier": {verifier}}
	if status, out := oauthForm(t, s, "/api/oauth/token", app.ID, "cnc_wrong", exchange); status != http.StatusUnauthorized || out["error"] != "invalid_client" {
		t.Errorf("wrong secret = %d %v", status, out)
	}
	status, tokens := oauthForm(t, s, "/api/oauth/token", app.ID, app.ClientSecret, exchange)
	if status != http.StatusOK || tokens["scope"] != "read write" {
		t.Fatalf("exchange = %d %v", status, tokens)
	}
	access, refresh := tokens["access_token"].(string), tokens["refresh_token"].(string)
	if status, out := oauthForm(t, s, "/api/oauth/token", app.ID, app.ClientSecret, exchange); status != http.StatusBadRequest || out["error"] != "invalid_grant" {
		t.Errorf("code used twice = %d %v", status, out)
	}
	// A wrong verifier spends the code too.
	bad := url.Values{"grant_type": {"authorization_code"}, "code": {answer(consent(), true).Get("code")}, "redirect_uri": {back}, "code_verifier": {strings.Repeat("w", 50)}}
	if status, out := oauthForm(t, s, "/api/oauth/token", app.ID, app.ClientSecret, bad); status != http.StatusBadRequest || out["error"] != "invalid_grant" {
		t.Errorf("wrong verifier = %d %v", status, out)
	}

	// The token acts as Ayşe, never administers.
	if res := s.call(http.MethodGet, "/api/channels/"+general+"/messages", access, nil, nil); res.StatusCode != http.StatusOK {
		t.Errorf("read = %d", res.StatusCode)
	}
	if status, _ := problemCode(t, s, http.MethodPost, "/api/channels/"+general+"/messages", access, map[string]string{"body": "from the board", "nonce": "oauth-nonce-1"}); status != http.StatusCreated {
		t.Errorf("write = %d", status)
	}
	if status, code := problemCode(t, s, http.MethodGet, "/api/me/apps", access, nil); status != http.StatusForbidden || code != auth.CodeTokenNotAllowed {
		t.Errorf("own apps with a token = %d %s", status, code)
	}

	// Refresh tokens rotate; using one again ends the grant.
	status, fresh := oauthForm(t, s, "/api/oauth/token", app.ID, app.ClientSecret, url.Values{"grant_type": {"refresh_token"}, "refresh_token": {refresh}})
	if status != http.StatusOK || fresh["refresh_token"] == refresh {
		t.Fatalf("refresh = %d", status)
	}
	if res := s.call(http.MethodGet, "/api/channels/"+general+"/messages", fresh["access_token"].(string), nil, nil); res.StatusCode != http.StatusOK {
		t.Errorf("refreshed token = %d", res.StatusCode)
	}
	if status, _ := oauthForm(t, s, "/api/oauth/token", app.ID, app.ClientSecret, url.Values{"grant_type": {"refresh_token"}, "refresh_token": {refresh}}); status != http.StatusBadRequest {
		t.Errorf("refresh reused = %d", status)
	}
	if res := s.call(http.MethodGet, "/api/channels/"+general+"/messages", fresh["access_token"].(string), nil, nil); res.StatusCode != http.StatusUnauthorized {
		t.Errorf("after reuse = %d", res.StatusCode)
	}

	// A public app proves itself with PKCE alone; the person disconnects it.
	var public struct {
		ID           string  `json:"id"`
		ClientSecret *string `json:"client_secret"`
	}
	s.call(http.MethodPost, "/api/admin/oauth-apps", admin, map[string]any{
		"name": "CLI", "redirect_uris": []string{"http://127.0.0.1/cb"}, "scopes": []string{"read"}, "confidential": false,
	}, &public)
	if public.ClientSecret != nil {
		t.Fatal("a public app got a secret")
	}
	loopback := "http://127.0.0.1:53111/cb" // any port on this computer
	loc := authorize(t, s, url.Values{"client_id": {public.ID}, "redirect_uri": {loopback}, "response_type": {"code"},
		"code_challenge": {pkce(verifier)}, "code_challenge_method": {"S256"}})
	var out struct {
		RedirectTo string `json:"redirect_to"`
	}
	s.call(http.MethodPost, "/api/oauth/requests/"+loc.Query().Get("request"), ayse, map[string]bool{"approve": true}, &out)
	u, _ := url.Parse(out.RedirectTo)
	status, cli := oauthForm(t, s, "/api/oauth/token", public.ID, "", url.Values{"grant_type": {"authorization_code"},
		"code": {u.Query().Get("code")}, "redirect_uri": {loopback}, "code_verifier": {verifier}})
	if status != http.StatusOK || cli["scope"] != "read" {
		t.Fatalf("public exchange = %d %v", status, cli)
	}
	cliToken := cli["access_token"].(string)
	if status, code := problemCode(t, s, http.MethodPost, "/api/channels/"+general+"/messages", cliToken, map[string]string{"body": "x", "nonce": "oauth-nonce-2"}); status != http.StatusForbidden || code != auth.CodeTokenScope {
		t.Errorf("read-only app writes = %d %s", status, code)
	}
	var mine struct {
		Apps []struct {
			ID   string `json:"id"`
			Name string `json:"name"`
		} `json:"apps"`
	}
	s.call(http.MethodGet, "/api/me/apps", ayse, nil, &mine)
	if len(mine.Apps) != 1 || mine.Apps[0].Name != "CLI" {
		t.Fatalf("my apps = %+v", mine.Apps)
	}
	if res := s.call(http.MethodDelete, "/api/me/apps/"+mine.Apps[0].ID, ayse, nil, nil); res.StatusCode != http.StatusNoContent {
		t.Errorf("disconnect = %d", res.StatusCode)
	}
	if res := s.call(http.MethodGet, "/api/channels/"+general+"/messages", cliToken, nil, nil); res.StatusCode != http.StatusUnauthorized {
		t.Errorf("after disconnecting = %d", res.StatusCode)
	}
	// Revocation answers 200 whatever the token.
	if status, _ := oauthForm(t, s, "/api/oauth/revoke", public.ID, "", url.Values{"token": {"unknown"}}); status != http.StatusOK {
		t.Errorf("revoke unknown = %d", status)
	}
	if n := s.count(`SELECT count(*) FROM audit_events WHERE action = 'oauth.app_disconnected'`); n != 2 {
		t.Errorf("disconnections audited = %d", n)
	}
}
