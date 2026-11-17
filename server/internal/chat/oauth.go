// SPDX-License-Identifier: AGPL-3.0-only

package chat

import (
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	openapi_types "github.com/oapi-codegen/runtime/types"

	"github.com/Cenacle-TR/cenacle/server/internal/api"
	"github.com/Cenacle-TR/cenacle/server/internal/audit"
	"github.com/Cenacle-TR/cenacle/server/internal/auth"
	"github.com/Cenacle-TR/cenacle/server/internal/httpx"
	"github.com/Cenacle-TR/cenacle/server/internal/policy"
	"github.com/Cenacle-TR/cenacle/server/internal/store"
)

// OAuth 2.0 apps (ADR 0061). The chat server is the authorization server of
// its own API: its API honours only its own opaque tokens (ADR 0004), so the
// apps' tokens are minted here, while Cenacle ID keeps saying who people are.
// The profile is RFC 9700's: authorization code only, PKCE (S256) for every
// app, exact redirect addresses, one-time codes, rotating refresh tokens
// whose reuse ends the grant.

// Addresses of the OAuth endpoints (under /api, so the proxies route them).
const (
	OAuthAuthorizePath = "/api/oauth/authorize"
	OAuthTokenPath     = "/api/oauth/token" //nolint:gosec // an address, not a credential
	OAuthRevokePath    = "/api/oauth/revoke"
	// OAuthConsentPath is the web app's page where people answer a request.
	OAuthConsentPath = "/oauth/consent"
)

const (
	oauthAccessTTL  = time.Hour
	oauthRefreshTTL = 90 * 24 * time.Hour
	// MaxOAuthApps is how many apps an installation may register.
	MaxOAuthApps = 100

	CodeOAuthAppLimit = "oauth_app_limit"
)

var (
	codeChallengeRE = regexp.MustCompile(`^[A-Za-z0-9_-]{43}$`)
	codeVerifierRE  = regexp.MustCompile(`^[A-Za-z0-9._~-]{43,128}$`)
	// A private-use scheme of a native app is a reversed domain name (RFC 8252).
	privateSchemeRE = regexp.MustCompile(`^[a-z][a-z0-9+-]*(\.[a-z0-9+-]+)+$`)
)

// oauthScopes reads a space-separated scope parameter: read when empty, write
// brings read along, and nothing else.
func oauthScopes(param string) ([]string, bool) {
	out := []string{auth.ScopeRead}
	for _, s := range strings.Fields(param) {
		switch s {
		case auth.ScopeRead:
		case auth.ScopeWrite:
			if !slices.Contains(out, s) {
				out = append(out, s)
			}
		default:
			return nil, false
		}
	}
	return out, true
}

func isLoopback(host string) bool {
	if host == "localhost" {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

// validRedirect is an address an app may register: https, http to this
// computer (native apps), or a native app's private-use scheme; never a
// fragment.
func validRedirect(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || len(raw) > 2000 || u.Fragment != "" || strings.Contains(raw, "#") || u.User != nil {
		return false
	}
	switch u.Scheme {
	case "https":
		return u.Host != ""
	case "http":
		return isLoopback(u.Hostname())
	default:
		return privateSchemeRE.MatchString(u.Scheme)
	}
}

// redirectMatches compares a requested address with a registered one: exactly,
// except that the port of a loopback address is free (RFC 8252, section 7.3).
func redirectMatches(registered, requested string) bool {
	if registered == requested {
		return true
	}
	a, err1 := url.Parse(registered)
	b, err2 := url.Parse(requested)
	if err1 != nil || err2 != nil || a.Scheme != "http" || b.Scheme != "http" || !isLoopback(a.Hostname()) {
		return false
	}
	return a.Hostname() == b.Hostname() && a.Path == b.Path && a.RawQuery == b.RawQuery && b.Fragment == ""
}

func (h *Handlers) consentURL(query url.Values) string {
	return strings.TrimSuffix(h.PublicURL, "/") + OAuthConsentPath + "?" + query.Encode()
}

// withParams adds parameters to an app's redirect address, and the issuer
// (RFC 9207) so the app knows which server answered.
func (h *Handlers) withParams(redirect string, params url.Values) string {
	u, err := url.Parse(redirect)
	if err != nil {
		return redirect
	}
	q := u.Query()
	for k, v := range params {
		for _, s := range v {
			if s != "" {
				q.Set(k, s)
			}
		}
	}
	q.Set("iss", strings.TrimSuffix(h.PublicURL, "/"))
	u.RawQuery = q.Encode()
	return u.String()
}

// OAuthAuthorize serves GET /api/oauth/authorize: it checks an app's request,
// keeps it and sends the person to the consent page. An unknown app or a
// redirect address that is not the app's is never redirected to.
func (h *Handlers) OAuthAuthorize(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	fail := func(code string) {
		http.Redirect(w, r, h.consentURL(url.Values{"error": {code}}), http.StatusSeeOther)
	}
	id, ok := parseID(q.Get("client_id"))
	if !ok {
		fail("unknown_app")
		return
	}
	app, err := h.Queries.GetOAuthApp(r.Context(), id)
	if err != nil || app.DisabledAt.Valid {
		if err != nil && !isNoRows(err) {
			h.Log.WarnContext(r.Context(), "oauth authorize", "error", err)
			fail("unavailable")
			return
		}
		fail("unknown_app")
		return
	}
	redirect := q.Get("redirect_uri")
	if redirect == "" || !slices.ContainsFunc(app.RedirectUris, func(reg string) bool { return redirectMatches(reg, redirect) }) {
		fail("bad_redirect")
		return
	}
	state := q.Get("state")
	back := func(code, detail string) {
		// redirect is one of the app's registered addresses (checked above).
		http.Redirect(w, r, h.withParams(redirect, url.Values{"error": {code}, "error_description": {detail}, "state": {state}}), http.StatusSeeOther) //nolint:gosec // see above
	}
	scopes, ok := oauthScopes(q.Get("scope"))
	switch {
	case q.Get("response_type") != "code":
		back("unsupported_response_type", "Only the authorization code flow is supported.")
	case q.Get("code_challenge_method") != "S256" || !codeChallengeRE.MatchString(q.Get("code_challenge")):
		back("invalid_request", "PKCE with S256 is required.")
	case utf8.RuneCountInString(state) > 500:
		back("invalid_request", "The state has up to 500 characters.")
	case !ok || slices.ContainsFunc(scopes, func(s string) bool { return !slices.Contains(app.Scopes, s) }):
		back("invalid_scope", "The app may not ask for this.")
	default:
		req, err := h.Queries.CreateOAuthRequest(r.Context(), store.CreateOAuthRequestParams{
			AppID: app.ID, RedirectUri: redirect, Scopes: scopes, State: state, CodeChallenge: q.Get("code_challenge"),
		})
		if err != nil {
			h.Log.WarnContext(r.Context(), "oauth authorize", "error", err)
			back("temporarily_unavailable", "Try again later.")
			return
		}
		http.Redirect(w, r, h.consentURL(url.Values{"request": {uuid(req).String()}}), http.StatusSeeOther)
	}
}

func origin(raw string) string {
	u, err := url.Parse(raw)
	if err != nil {
		return ""
	}
	if u.Host == "" {
		return u.Scheme + ":"
	}
	return u.Scheme + "://" + u.Host
}

// consentPerson: people signed in to Cenacle, not guests, answer requests and
// see their apps.
func consentPerson(w http.ResponseWriter, r *http.Request, p auth.Principal) bool {
	if !person(w, r, p) {
		return false
	}
	if policy.IsGuest(p.User) {
		forbidden(w, r, httpx.CodeForbidden, "Guests do not allow apps.")
		return false
	}
	return true
}

func scopesAPI(scopes []string) []api.TokenScope {
	out := make([]api.TokenScope, len(scopes))
	for i, s := range scopes {
		out[i] = api.TokenScope(s)
	}
	return out
}

// GetOAuthRequest implements api.ServerInterface.
func (h *Handlers) GetOAuthRequest(w http.ResponseWriter, r *http.Request, id openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok || !consentPerson(w, r, p) {
		return
	}
	row, err := h.Queries.GetOAuthRequest(r.Context(), pgUUID(id))
	if isNoRows(err) {
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusNotFound, Code: httpx.CodeNotFound,
			Detail: "This request has expired or was answered; start again from the app."})
		return
	}
	if err != nil {
		h.unavailable(w, r, "oauth request", err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, api.OAuthConsent{
		Id: id, App: api.OAuthAppSummary{Id: uuid(row.OauthApp.ID), Name: row.OauthApp.Name,
			Description: row.OauthApp.Description, HomepageUrl: row.OauthApp.HomepageUrl},
		Scopes: scopesAPI(row.OauthRequest.Scopes), RedirectOrigin: origin(row.OauthRequest.RedirectUri),
		ExpiresAt: row.OauthRequest.ExpiresAt,
	})
}

// AnswerOAuthRequest implements api.ServerInterface.
func (h *Handlers) AnswerOAuthRequest(w http.ResponseWriter, r *http.Request, id openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok || !consentPerson(w, r, p) {
		return
	}
	var in api.OAuthAnswer
	if !decode(w, r, &in) {
		return
	}
	var to string
	err := h.inTx(r.Context(), func(q *store.Queries) error {
		req, err := q.TakeOAuthRequest(r.Context(), pgUUID(id))
		if err != nil {
			return err
		}
		app, err := q.GetOAuthApp(r.Context(), req.AppID)
		if err != nil {
			return err
		}
		if app.DisabledAt.Valid {
			return pgx.ErrNoRows
		}
		if !in.Approve {
			to = h.withParams(req.RedirectUri, url.Values{"error": {"access_denied"}, "state": {req.State}})
			return nil
		}
		grant, err := q.UpsertOAuthGrant(r.Context(), store.UpsertOAuthGrantParams{AppID: app.ID, UserID: p.User.ID, Scopes: req.Scopes})
		if err != nil {
			return err
		}
		code, hash := auth.NewSecret("")
		if err := q.CreateOAuthCode(r.Context(), store.CreateOAuthCodeParams{
			CodeHash: hash, GrantID: grant.ID, RedirectUri: req.RedirectUri, CodeChallenge: req.CodeChallenge, Scopes: req.Scopes,
		}); err != nil {
			return err
		}
		h.record(r, pgtype.UUID{}, audit.OAuthAppAllowed, "oauth_app", uuid(app.ID).String(),
			map[string]any{"name": app.Name, "scopes": req.Scopes})
		to = h.withParams(req.RedirectUri, url.Values{"code": {code}, "state": {req.State}})
		return nil
	})
	if isNoRows(err) {
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusNotFound, Code: httpx.CodeNotFound,
			Detail: "This request has expired or was answered; start again from the app."})
		return
	}
	if err != nil {
		h.unavailable(w, r, "answer oauth request", err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, api.OAuthRedirect{RedirectTo: to})
}

// oauthError answers the token and revocation endpoints (RFC 6749, 5.2).
func oauthError(w http.ResponseWriter, status int, code, detail string) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	if status == http.StatusUnauthorized {
		w.Header().Set("WWW-Authenticate", `Basic realm="cenacle"`)
	}
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]string{"error": code, "error_description": detail})
}

// oauthClient authenticates the app calling the token or revocation endpoint:
// with its secret (HTTP Basic or the form), or by its id alone when it is a
// public app.
func (h *Handlers) oauthClient(w http.ResponseWriter, r *http.Request) (store.OauthApp, bool) {
	id, secret, basic := r.BasicAuth()
	if basic {
		// RFC 6749, 2.3.1: both are form-encoded inside Basic.
		id, _ = url.QueryUnescape(id)
		secret, _ = url.QueryUnescape(secret)
	} else {
		id, secret = r.PostForm.Get("client_id"), r.PostForm.Get("client_secret")
	}
	uid, ok := parseID(id)
	if !ok {
		oauthError(w, http.StatusUnauthorized, "invalid_client", "Unknown app.")
		return store.OauthApp{}, false
	}
	app, err := h.Queries.GetOAuthApp(r.Context(), uid)
	if err != nil && !isNoRows(err) {
		h.Log.WarnContext(r.Context(), "oauth client", "error", err)
		oauthError(w, http.StatusServiceUnavailable, "temporarily_unavailable", "Try again later.")
		return app, false
	}
	switch {
	case err != nil || app.DisabledAt.Valid:
		oauthError(w, http.StatusUnauthorized, "invalid_client", "Unknown app.")
		return app, false
	case app.SecretHash != nil && subtle.ConstantTimeCompare(auth.HashSecret(secret), app.SecretHash) != 1:
		oauthError(w, http.StatusUnauthorized, "invalid_client", "The app's secret is wrong.")
		return app, false
	}
	return app, true
}

func parseOAuthForm(w http.ResponseWriter, r *http.Request) bool {
	r.Body = http.MaxBytesReader(w, r.Body, 16<<10)
	if err := r.ParseForm(); err != nil {
		oauthError(w, http.StatusBadRequest, "invalid_request", "The request is not a form.")
		return false
	}
	return true
}

// OAuthToken serves POST /api/oauth/token: codes and refresh tokens for new
// tokens.
func (h *Handlers) OAuthToken(w http.ResponseWriter, r *http.Request) {
	if !parseOAuthForm(w, r) {
		return
	}
	app, ok := h.oauthClient(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	var grant pgtype.UUID
	var scopes []string
	switch r.PostForm.Get("grant_type") {
	case "authorization_code":
		code, err := h.Queries.TakeOAuthCode(ctx, store.TakeOAuthCodeParams{CodeHash: auth.HashSecret(r.PostForm.Get("code")), AppID: app.ID})
		if err != nil && !isNoRows(err) {
			h.Log.WarnContext(ctx, "oauth code", "error", err)
			oauthError(w, http.StatusServiceUnavailable, "temporarily_unavailable", "Try again later.")
			return
		}
		verifier := r.PostForm.Get("code_verifier")
		sum := sha256.Sum256([]byte(verifier))
		switch {
		case err != nil || code.ExpiresAt.Before(time.Now()):
			oauthError(w, http.StatusBadRequest, "invalid_grant", "The code is unknown, used or expired.")
			return
		case code.RedirectUri != r.PostForm.Get("redirect_uri"):
			oauthError(w, http.StatusBadRequest, "invalid_grant", "The redirect address differs from the request's.")
			return
		case !codeVerifierRE.MatchString(verifier) ||
			subtle.ConstantTimeCompare([]byte(base64.RawURLEncoding.EncodeToString(sum[:])), []byte(code.CodeChallenge)) != 1:
			oauthError(w, http.StatusBadRequest, "invalid_grant", "The code verifier does not match.")
			return
		}
		grant, scopes = code.GrantID, code.Scopes
	case "refresh_token":
		hash := auth.HashSecret(r.PostForm.Get("refresh_token"))
		row, err := h.Queries.UseOAuthRefreshToken(ctx, store.UseOAuthRefreshTokenParams{TokenHash: hash, AppID: app.ID})
		if isNoRows(err) {
			// A refresh token used again: someone else has a copy. End the grant.
			if spent, err := h.Queries.SpentOAuthRefreshToken(ctx, store.SpentOAuthRefreshTokenParams{TokenHash: hash, AppID: app.ID}); err == nil {
				if g, err := h.Queries.DeleteOAuthGrant(ctx, spent); err == nil {
					h.Audit.Record(ctx, audit.Event{Actor: g.UserID, Action: audit.OAuthAppDisconnected, IP: auth.ClientIP(r, h.TrustProxy),
						TargetType: "oauth_app", TargetID: uuid(app.ID).String(),
						Detail: map[string]any{"name": app.Name, "reason": "refresh_token_reused"}})
				}
			}
			oauthError(w, http.StatusBadRequest, "invalid_grant", "The refresh token is unknown, used or expired.")
			return
		}
		if err != nil {
			h.Log.WarnContext(ctx, "oauth refresh", "error", err)
			oauthError(w, http.StatusServiceUnavailable, "temporarily_unavailable", "Try again later.")
			return
		}
		grant, scopes = row.GrantID, row.Scopes
	default:
		oauthError(w, http.StatusBadRequest, "unsupported_grant_type", "Use authorization_code or refresh_token.")
		return
	}
	// What the app may still ask for.
	scopes = slices.DeleteFunc(slices.Clone(scopes), func(s string) bool { return !slices.Contains(app.Scopes, s) })
	if len(scopes) == 0 {
		oauthError(w, http.StatusBadRequest, "invalid_scope", "The app may no longer ask for this.")
		return
	}
	access, accessHash := auth.NewSecret(auth.OAuthAccessPrefix)
	refresh, refreshHash := auth.NewSecret(auth.OAuthRefreshPrefix)
	now := time.Now()
	err := h.inTx(ctx, func(q *store.Queries) error {
		if err := q.CreateOAuthToken(ctx, store.CreateOAuthTokenParams{GrantID: grant, Kind: "access", TokenHash: accessHash,
			Scopes: scopes, ExpiresAt: now.Add(oauthAccessTTL)}); err != nil {
			return err
		}
		return q.CreateOAuthToken(ctx, store.CreateOAuthTokenParams{GrantID: grant, Kind: "refresh", TokenHash: refreshHash,
			Scopes: scopes, ExpiresAt: now.Add(oauthRefreshTTL)})
	})
	if err != nil {
		// The grant may have gone meanwhile (the person disconnected the app).
		h.Log.WarnContext(ctx, "oauth tokens", "error", err)
		oauthError(w, http.StatusBadRequest, "invalid_grant", "The app is no longer allowed.")
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	_ = json.NewEncoder(w).Encode(map[string]any{
		"access_token": access, "token_type": "Bearer", "expires_in": int(oauthAccessTTL / time.Second),
		"refresh_token": refresh, "scope": strings.Join(scopes, " "),
	})
}

// OAuthRevoke serves POST /api/oauth/revoke (RFC 7009): an access token ends
// alone; a refresh token ends the grant with all its tokens.
func (h *Handlers) OAuthRevoke(w http.ResponseWriter, r *http.Request) {
	if !parseOAuthForm(w, r) {
		return
	}
	app, ok := h.oauthClient(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	t, err := h.Queries.GetOAuthTokenGrant(ctx, store.GetOAuthTokenGrantParams{TokenHash: auth.HashSecret(r.PostForm.Get("token")), AppID: app.ID})
	switch {
	case err == nil && t.Kind == "refresh":
		if g, err := h.Queries.DeleteOAuthGrant(ctx, t.GrantID); err == nil {
			h.Audit.Record(ctx, audit.Event{Actor: g.UserID, Action: audit.OAuthAppDisconnected, IP: auth.ClientIP(r, h.TrustProxy),
				TargetType: "oauth_app", TargetID: uuid(app.ID).String(), Detail: map[string]any{"name": app.Name, "reason": "revoked_by_app"}})
		}
	case err == nil:
		err = h.Queries.DeleteOAuthToken(ctx, t.ID)
	}
	if err != nil && !isNoRows(err) {
		h.Log.WarnContext(ctx, "oauth revoke", "error", err)
		oauthError(w, http.StatusServiceUnavailable, "temporarily_unavailable", "Try again later.")
		return
	}
	// Unknown tokens are revoked as far as the app is concerned.
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
}

// ListAuthorizedApps implements api.ServerInterface.
func (h *Handlers) ListAuthorizedApps(w http.ResponseWriter, r *http.Request) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok || !person(w, r, p) {
		return
	}
	rows, err := h.Queries.ListUserOAuthGrants(r.Context(), p.User.ID)
	if err != nil {
		h.unavailable(w, r, "authorized apps", err)
		return
	}
	out := make([]api.AuthorizedApp, 0, len(rows))
	for _, g := range rows {
		out = append(out, api.AuthorizedApp{Id: uuid(g.ID), AppId: uuid(g.AppID), Name: g.Name, Description: g.Description,
			HomepageUrl: g.HomepageUrl, Scopes: scopesAPI(g.Scopes), CreatedAt: g.CreatedAt, LastUsedAt: timePtr(g.LastUsedAt)})
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"apps": out})
}

// DisconnectAuthorizedApp implements api.ServerInterface.
func (h *Handlers) DisconnectAuthorizedApp(w http.ResponseWriter, r *http.Request, id openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok || !person(w, r, p) {
		return
	}
	appID, err := h.Queries.DeleteUserOAuthGrant(r.Context(), store.DeleteUserOAuthGrantParams{ID: pgUUID(id), UserID: p.User.ID})
	if isNoRows(err) {
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusNotFound, Code: httpx.CodeNotFound, Detail: "No such app."})
		return
	}
	if err != nil {
		h.unavailable(w, r, "disconnect app", err)
		return
	}
	h.record(r, pgtype.UUID{}, audit.OAuthAppDisconnected, "oauth_app", uuid(appID).String(), map[string]any{"reason": "person"})
	w.WriteHeader(http.StatusNoContent)
}

func oauthAppAPI(a store.OauthApp, people int64) api.OAuthApp {
	return api.OAuthApp{Id: uuid(a.ID), Name: a.Name, Description: a.Description, HomepageUrl: a.HomepageUrl,
		RedirectUris: a.RedirectUris, Scopes: scopesAPI(a.Scopes), Confidential: a.SecretHash != nil,
		Disabled: a.DisabledAt.Valid, People: people, CreatedAt: a.CreatedAt}
}

// cleanOAuthApp checks an app as sent.
func cleanOAuthApp(in api.OAuthAppInput) (store.CreateOAuthAppParams, string) {
	out := store.CreateOAuthAppParams{Name: strings.TrimSpace(in.Name), Description: strings.TrimSpace(deref1(in.Description)),
		HomepageUrl: strings.TrimSpace(deref1(in.HomepageUrl)), RedirectUris: []string{}, Scopes: []string{auth.ScopeRead}}
	switch {
	case out.Name == "" || utf8.RuneCountInString(out.Name) > 80:
		return out, "An app's name has 1 to 80 characters."
	case utf8.RuneCountInString(out.Description) > 300:
		return out, "An app's description has up to 300 characters."
	case out.HomepageUrl != "" && (len(out.HomepageUrl) > 2000 || !strings.HasPrefix(out.HomepageUrl, "https://") && !strings.HasPrefix(out.HomepageUrl, "http://")):
		return out, "The homepage is an http or https address."
	case len(in.RedirectUris) == 0 || len(in.RedirectUris) > 10:
		return out, "An app has 1 to 10 redirect addresses."
	}
	for _, u := range in.RedirectUris {
		u = strings.TrimSpace(u)
		if !validRedirect(u) {
			return out, "Redirect addresses are https, http to this computer (localhost, 127.0.0.1, [::1]) or a native app's scheme such as com.example.app:/callback, without a fragment."
		}
		if !slices.Contains(out.RedirectUris, u) {
			out.RedirectUris = append(out.RedirectUris, u)
		}
	}
	for _, s := range in.Scopes {
		switch s {
		case api.TokenScopeRead:
		case api.TokenScopeWrite:
			if !slices.Contains(out.Scopes, auth.ScopeWrite) {
				out.Scopes = append(out.Scopes, auth.ScopeWrite)
			}
		}
	}
	return out, ""
}

// ListOAuthApps implements api.ServerInterface.
func (h *Handlers) ListOAuthApps(w http.ResponseWriter, r *http.Request) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok || !h.requireAdmin(w, r, p, auth.AdminView, auth.AdminBots) {
		return
	}
	rows, err := h.Queries.ListOAuthApps(r.Context())
	if err != nil {
		h.unavailable(w, r, "oauth apps", err)
		return
	}
	out := make([]api.OAuthApp, 0, len(rows))
	for _, a := range rows {
		out = append(out, oauthAppAPI(store.OauthApp{ID: a.ID, Name: a.Name, Description: a.Description, HomepageUrl: a.HomepageUrl,
			RedirectUris: a.RedirectUris, Scopes: a.Scopes, SecretHash: a.SecretHash, CreatedAt: a.CreatedAt, DisabledAt: a.DisabledAt}, a.People))
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"apps": out})
}

func (h *Handlers) recordOAuthApp(r *http.Request, a store.OauthApp, change string) {
	h.record(r, pgtype.UUID{}, audit.OAuthAppChanged, "oauth_app", uuid(a.ID).String(), map[string]any{
		"change": change, "name": a.Name, "redirect_uris": a.RedirectUris, "scopes": a.Scopes, "disabled": a.DisabledAt.Valid,
	})
}

// CreateOAuthApp implements api.ServerInterface.
func (h *Handlers) CreateOAuthApp(w http.ResponseWriter, r *http.Request) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok || !h.requireAdmin(w, r, p, auth.AdminBots) {
		return
	}
	var in api.OAuthAppInput
	if !decode(w, r, &in) {
		return
	}
	arg, problem := cleanOAuthApp(in)
	if problem != "" {
		badRequest(w, r, problem)
		return
	}
	if n, err := h.Queries.CountOAuthApps(r.Context()); err != nil {
		h.unavailable(w, r, "count oauth apps", err)
		return
	} else if n >= MaxOAuthApps {
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusConflict, Code: CodeOAuthAppLimit, Detail: "An installation has up to 100 apps."})
		return
	}
	var secret string
	if in.Confidential {
		secret, arg.SecretHash = auth.NewSecret(auth.OAuthSecretPrefix)
	}
	arg.CreatedBy = p.User.ID
	app, err := h.Queries.CreateOAuthApp(r.Context(), arg)
	if err != nil {
		h.unavailable(w, r, "create oauth app", err)
		return
	}
	h.recordOAuthApp(r, app, "created")
	// api.OAuthAppCreated is the app with its secret, once.
	out := struct {
		api.OAuthApp
		ClientSecret *string `json:"client_secret,omitempty"`
	}{OAuthApp: oauthAppAPI(app, 0)}
	if secret != "" {
		out.ClientSecret = &secret
	}
	httpx.WriteJSON(w, http.StatusCreated, out)
}

// UpdateOAuthApp implements api.ServerInterface.
func (h *Handlers) UpdateOAuthApp(w http.ResponseWriter, r *http.Request, id openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok || !h.requireAdmin(w, r, p, auth.AdminBots) {
		return
	}
	var in api.OAuthAppInput
	if !decode(w, r, &in) {
		return
	}
	arg, problem := cleanOAuthApp(in)
	if problem != "" {
		badRequest(w, r, problem)
		return
	}
	app, err := h.Queries.UpdateOAuthApp(r.Context(), store.UpdateOAuthAppParams{ID: pgUUID(id), Name: arg.Name,
		Description: arg.Description, HomepageUrl: arg.HomepageUrl, RedirectUris: arg.RedirectUris, Scopes: arg.Scopes,
		Disabled: in.Disabled != nil && *in.Disabled})
	if isNoRows(err) {
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusNotFound, Code: httpx.CodeNotFound, Detail: "No such app."})
		return
	}
	if err != nil {
		h.unavailable(w, r, "update oauth app", err)
		return
	}
	h.recordOAuthApp(r, app, "updated")
	httpx.WriteJSON(w, http.StatusOK, oauthAppAPI(app, 0))
}

// RotateOAuthAppSecret implements api.ServerInterface.
func (h *Handlers) RotateOAuthAppSecret(w http.ResponseWriter, r *http.Request, id openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok || !h.requireAdmin(w, r, p, auth.AdminBots) {
		return
	}
	secret, hash := auth.NewSecret(auth.OAuthSecretPrefix)
	app, err := h.Queries.SetOAuthAppSecret(r.Context(), store.SetOAuthAppSecretParams{ID: pgUUID(id), SecretHash: hash})
	if isNoRows(err) {
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusNotFound, Code: httpx.CodeNotFound,
			Detail: "No such app with a secret (public apps have none)."})
		return
	}
	if err != nil {
		h.unavailable(w, r, "rotate oauth app secret", err)
		return
	}
	h.recordOAuthApp(r, app, "secret_rotated")
	httpx.WriteJSON(w, http.StatusOK, api.OAuthAppSecret{ClientSecret: secret})
}

// DeleteOAuthApp implements api.ServerInterface.
func (h *Handlers) DeleteOAuthApp(w http.ResponseWriter, r *http.Request, id openapi_types.UUID) {
	p, ok := auth.RequirePrincipal(w, r, h.Cookies)
	if !ok || !h.requireAdmin(w, r, p, auth.AdminBots) {
		return
	}
	name, err := h.Queries.DeleteOAuthApp(r.Context(), pgUUID(id))
	if isNoRows(err) {
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusNotFound, Code: httpx.CodeNotFound, Detail: "No such app."})
		return
	}
	if err != nil {
		h.unavailable(w, r, "delete oauth app", err)
		return
	}
	h.record(r, pgtype.UUID{}, audit.OAuthAppChanged, "oauth_app", id.String(), map[string]any{"change": "deleted", "name": name})
	w.WriteHeader(http.StatusNoContent)
}
