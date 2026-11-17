// SPDX-License-Identifier: AGPL-3.0-only

package auth

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"
	"github.com/jackc/pgx/v5"
	"golang.org/x/oauth2"

	"github.com/Cenacle-TR/cenacle/server/internal/api"
	"github.com/Cenacle-TR/cenacle/server/internal/audit"
	"github.com/Cenacle-TR/cenacle/server/internal/events"
	"github.com/Cenacle-TR/cenacle/server/internal/groups"
	"github.com/Cenacle-TR/cenacle/server/internal/httpx"
	"github.com/Cenacle-TR/cenacle/server/internal/profiles"
	"github.com/Cenacle-TR/cenacle/server/internal/store"
)

// AuthService is the value of users.auth_service for Cenacle ID accounts.
const AuthService = "cenacle-id"

// flowTTL bounds how long a user may take on the sign-in pages of Cenacle ID
// (its interaction lifetime is 15 minutes).
const flowTTL = 15 * time.Minute

// ThemeParam carries the theme chosen in the app (light or dark) to Cenacle
// ID's authorization endpoint, so its pages match the app.
const ThemeParam = "cenacle_theme"

// Error codes passed to the web app in /signin?error=..., mapped to localized text there.
const (
	signinCancelled   = "cancelled"   // the user cancelled at Cenacle ID
	signinExpired     = "expired"     // the flow is unknown, used or too old
	signinFailed      = "failed"      // the IdP response did not verify
	signinUnavailable = "unavailable" // Cenacle ID or the database is unreachable
	signinWebAppOff   = "web_app_off" // the web app is turned off on this server
	signinNetwork     = "network"     // the session policy does not allow this network
)

// FlowStore keeps the state of sign-ins in progress. Take must return a value
// at most once (Valkey GETDEL).
type FlowStore interface {
	PutNew(ctx context.Context, key string, value []byte, ttl time.Duration) error
	Take(ctx context.Context, key string) ([]byte, error)
}

// flow is what the server remembers between the redirect to the IdP and the callback.
type flow struct {
	Verifier string `json:"verifier"`
	Nonce    string `json:"nonce"`
	ReturnTo string `json:"return_to"`
	// Desktop is the S256 challenge of a desktop sign-in ("" in a browser).
	Desktop string `json:"desktop,omitempty"`
}

// Handlers implements the auth operations of the API.
type Handlers struct {
	IdP      *IdentityProvider
	Sessions *Sessions
	Users    store.Querier
	Flows    FlowStore
	Cookies  Cookies
	// PublicURL is the origin of the web app.
	PublicURL *url.URL
	// TrustProxy takes the client address from X-Forwarded-For.
	TrustProxy bool
	// AdminEmail is the verified address of the administrator ("" for none).
	AdminEmail string
	// Audit records ended sessions; optional.
	Audit *audit.Log
	// Ephemeral tells open connections that sessions ended; optional.
	Ephemeral *events.Ephemeral
	// MaxFileSize is the largest file in bytes; 0 when files are off.
	MaxFileSize int64
	// AI: the operator configured a model (workspaces may turn AI on).
	AI bool
	// WebApp decides whether browsers may sign in; nil keeps it on.
	WebApp *WebApp
	// DesktopMinVersion is the oldest desktop app accepted ("" any).
	DesktopMinVersion string
	// PrivacyURL is the operator's privacy policy ("" none).
	PrivacyURL string
	// SourceURL is the source code of this server ("" none).
	SourceURL string
	// GroupRenames follows Cenacle ID's group renames before a sign-in
	// applies the person's groups (the directory feed); optional.
	GroupRenames GroupRenames
	Log          *slog.Logger
}

// GroupRenames applies the group name changes at Cenacle ID the chat has not
// applied yet (groups.Feed).
type GroupRenames interface {
	FollowRenames(ctx context.Context) error
}

// RenamesTimeout bounds how long a sign-in waits for group renames.
const RenamesTimeout = 2 * time.Second

// followRenames applies pending group renames before a person's groups are,
// so mappings of a renamed group do not take memberships back and give them
// again. Only an identity provider's groups ("<provider>/<group>") are
// renamed. A failure leaves it to the directory feed: it never fails a
// sign-in, nor holds it up for long.
func (h *Handlers) followRenames(ctx context.Context, names []string) {
	if h.GroupRenames == nil || !slices.ContainsFunc(names, func(n string) bool { return strings.Contains(n, "/") }) {
		return
	}
	ctx, cancel := context.WithTimeout(ctx, RenamesTimeout)
	defer cancel()
	if err := h.GroupRenames.FollowRenames(ctx); err != nil {
		h.Log.WarnContext(ctx, "group renames before sign-in", "error", err)
	}
}

func randomString() string {
	b := make([]byte, 32)
	_, _ = rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)
}

func flowKey(state string) string { return "cenacle:auth:flow:" + state }

// Login implements api.ServerInterface.
func (h *Handlers) Login(w http.ResponseWriter, r *http.Request, params api.LoginParams) {
	returnTo := "/"
	if params.ReturnTo != nil {
		returnTo = SafeReturnPath(*params.ReturnTo)
	}
	desktop := deref(params.Desktop)
	if desktop != "" && !desktopChallenge.MatchString(desktop) {
		h.redirectSigninError(w, r, signinFailed, returnTo)
		return
	}
	// The desktop app signs in while the web app is off.
	if on, err := h.WebApp.Enabled(r.Context()); desktop == "" && (err != nil || !on) {
		code := signinWebAppOff
		if err != nil {
			code = signinUnavailable
		}
		h.redirectSigninError(w, r, code, returnTo)
		return
	}
	provider, _, err := h.IdP.discover(r.Context())
	if err != nil {
		h.Log.ErrorContext(r.Context(), "sign-in unavailable", "error", err,
			"request_id", httpx.RequestIDFrom(r.Context()))
		h.redirectSigninError(w, r, signinUnavailable, returnTo)
		return
	}

	state := randomString()
	f := flow{Verifier: oauth2.GenerateVerifier(), Nonce: randomString(), ReturnTo: returnTo, Desktop: desktop}
	value, _ := json.Marshal(f)
	if err := h.Flows.PutNew(r.Context(), flowKey(state), value, flowTTL); err != nil {
		h.Log.ErrorContext(r.Context(), "store sign-in flow", "error", err,
			"request_id", httpx.RequestIDFrom(r.Context()))
		h.redirectSigninError(w, r, signinUnavailable, returnTo)
		return
	}
	// The state is also bound to this browser, so a callback URL cannot be
	// replayed in someone else's browser (login CSRF).
	h.Cookies.setFlow(w, state, flowTTL)

	opts := []oauth2.AuthCodeOption{oauth2.S256ChallengeOption(f.Verifier), oidc.Nonce(f.Nonce)}
	// Cenacle ID's pages take the theme chosen in the app.
	if params.Theme != nil && params.Theme.Valid() {
		opts = append(opts, oauth2.SetAuthURLParam(ThemeParam, string(*params.Theme)))
	}
	target := h.IdP.oauth2Config(provider).AuthCodeURL(state, opts...)
	http.Redirect(w, r, target, http.StatusFound)
}

// AuthCallback implements api.ServerInterface.
func (h *Handlers) AuthCallback(w http.ResponseWriter, r *http.Request, params api.AuthCallbackParams) {
	ctx := r.Context()
	log := h.Log.With("request_id", httpx.RequestIDFrom(ctx))
	state := deref(params.State)
	cookieState := h.Cookies.flow(r)
	h.Cookies.clearFlow(w)

	if state == "" || cookieState == "" ||
		subtle.ConstantTimeCompare([]byte(state), []byte(cookieState)) != 1 {
		log.InfoContext(ctx, "sign-in callback without matching state")
		h.redirectSigninError(w, r, signinExpired, "/")
		return
	}
	raw, err := h.Flows.Take(ctx, flowKey(state))
	if err != nil {
		log.InfoContext(ctx, "sign-in flow not found", "error", err)
		h.redirectSigninError(w, r, signinExpired, "/")
		return
	}
	var f flow
	if err := json.Unmarshal(raw, &f); err != nil {
		log.ErrorContext(ctx, "decode sign-in flow", "error", err)
		h.redirectSigninError(w, r, signinFailed, "/")
		return
	}

	if e := deref(params.Error); e != "" {
		code := signinFailed
		if e == "access_denied" {
			code = signinCancelled
		}
		log.InfoContext(ctx, "sign-in ended at the identity provider", "error", e,
			"error_description", deref(params.ErrorDescription))
		h.redirectSigninError(w, r, code, f.ReturnTo)
		return
	}

	principal, err := h.finishSignIn(ctx, params, f, h.clientInfo(r))
	if err != nil {
		code := signinFailed
		var unavailable errUnavailable
		switch {
		case errors.Is(err, ErrNetworkNotAllowed):
			code = signinNetwork
		case errors.As(err, &unavailable):
			code = signinUnavailable
		}
		log.WarnContext(ctx, "sign-in failed", "error", err)
		h.redirectSigninError(w, r, code, f.ReturnTo)
		return
	}
	if f.Desktop != "" {
		// The desktop app's window stops at this address and exchanges the code.
		code, err := h.handOver(ctx, principal, f.Desktop)
		if err != nil {
			log.ErrorContext(ctx, "hand the session to the desktop app", "error", err)
			h.redirectSigninError(w, r, signinUnavailable, f.ReturnTo)
			return
		}
		log.InfoContext(ctx, "signed in", "user_id", principal.session.UserID, "client", "desktop")
		// Our own origin and path; the code is our random value.
		target := h.PublicURL.String() + DesktopSignedInPath + "?" + url.Values{"code": {code}}.Encode()
		http.Redirect(w, r, target, http.StatusFound) //nolint:gosec // see above
		return
	}
	h.Cookies.setSession(w, principal.token, principal.session.ExpiresAt)
	log.InfoContext(ctx, "signed in", "user_id", principal.session.UserID)
	http.Redirect(w, r, h.PublicURL.String()+f.ReturnTo, http.StatusFound)
}

// errUnavailable marks failures of a dependency rather than of the response.
type errUnavailable struct{ error }

func (e errUnavailable) Unwrap() error { return e.error }

type signedIn struct {
	token   string
	session store.Session
}

func (h *Handlers) finishSignIn(ctx context.Context, params api.AuthCallbackParams, f flow, client ClientInfo) (signedIn, error) {
	provider, meta, err := h.IdP.discover(ctx)
	if err != nil {
		return signedIn{}, errUnavailable{err}
	}
	// RFC 9207: the response must name the issuer we started with (mix-up defense).
	iss := deref(params.Iss)
	if (meta.AuthorizationResponseIss || iss != "") && iss != h.IdP.Issuer {
		return signedIn{}, errors.New("authorization response from another issuer")
	}
	code := deref(params.Code)
	if code == "" {
		return signedIn{}, errors.New("authorization response without code")
	}

	octx := h.IdP.clientContext(ctx)
	token, err := h.IdP.oauth2Config(provider).Exchange(octx, code, oauth2.VerifierOption(f.Verifier))
	if err != nil {
		var re *oauth2.RetrieveError
		if errors.As(err, &re) {
			return signedIn{}, err // rejected by the IdP
		}
		return signedIn{}, errUnavailable{err}
	}
	rawID, _ := token.Extra("id_token").(string)
	if rawID == "" {
		return signedIn{}, errors.New("token response without id_token")
	}
	idToken, err := provider.Verifier(&oidc.Config{ClientID: h.IdP.ClientID}).Verify(octx, rawID)
	if err != nil {
		return signedIn{}, err
	}
	if subtle.ConstantTimeCompare([]byte(idToken.Nonce), []byte(f.Nonce)) != 1 {
		return signedIn{}, errors.New("id token nonce mismatch")
	}
	// The IdP's session id, for back-channel logout (absent when not registered).
	var idSession struct {
		SID string `json:"sid"`
	}
	if err := idToken.Claims(&idSession); err != nil {
		return signedIn{}, err
	}

	info, err := provider.UserInfo(octx, oauth2.StaticTokenSource(token))
	if err != nil {
		return signedIn{}, errUnavailable{err}
	}
	if info.Subject != idToken.Subject {
		return signedIn{}, errors.New("userinfo subject differs from id token")
	}
	var profile struct {
		Name     string   `json:"name"`
		Username string   `json:"preferred_username"`
		Groups   []string `json:"groups"`
		Role     string   `json:"cenacle_role"`
	}
	if err := info.Claims(&profile); err != nil {
		return signedIn{}, err
	}

	// A person imported from another chat (by e-mail address) gets their
	// history when they first sign in with that verified address.
	if info.EmailVerified && info.Email != "" {
		exists, err := h.Users.UserExists(ctx, store.UserExistsParams{AuthService: AuthService, AuthData: idToken.Subject})
		if err != nil {
			return signedIn{}, errUnavailable{err}
		}
		if !exists {
			_, err := h.Users.ClaimImportedUser(ctx, store.ClaimImportedUserParams{
				AuthService: AuthService, AuthData: idToken.Subject, DisplayName: profile.Name, Email: info.Email,
			})
			if err != nil && !errors.Is(err, pgx.ErrNoRows) {
				return signedIn{}, errUnavailable{err}
			}
		}
	}
	user, err := h.Users.UpsertUserFromIdentity(ctx, store.UpsertUserFromIdentityParams{
		AuthService:   AuthService,
		AuthData:      idToken.Subject,
		Email:         info.Email,
		EmailVerified: info.EmailVerified,
		DisplayName:   profile.Name,
	})
	if err != nil {
		return signedIn{}, errUnavailable{err}
	}
	h.followRenames(ctx, profile.Groups)
	if err := groups.Apply(ctx, h.Users, user, groups.Profile{
		Username: profile.Username, Role: profile.Role, Groups: profile.Groups,
	}, h.AdminEmail); err != nil {
		return signedIn{}, errUnavailable{err}
	}
	// The name or address may have changed at Cenacle ID.
	if err := profiles.Updated(ctx, h.Users, user.ID); err != nil {
		return signedIn{}, errUnavailable{err}
	}
	sessionToken, session, err := h.Sessions.Create(ctx, user.ID, client, idSession.SID)
	if err != nil {
		return signedIn{}, errUnavailable{err}
	}
	return signedIn{token: sessionToken, session: session}, nil
}

// Logout implements api.ServerInterface. It succeeds without a session too,
// so a client can always clear its state.
func (h *Handlers) Logout(w http.ResponseWriter, r *http.Request) {
	if p, ok := PrincipalFrom(r.Context()); ok {
		if err := h.Sessions.Delete(r.Context(), p.Session.ID); err != nil {
			h.Log.ErrorContext(r.Context(), "delete session", "error", err,
				"request_id", httpx.RequestIDFrom(r.Context()))
			httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusServiceUnavailable, Code: httpx.CodeUnavailable})
			return
		}
	}
	h.Cookies.clearSession(w)
	// A shared computer keeps nothing: files and pictures leave the cache.
	w.Header().Set("Clear-Site-Data", `"cache"`)
	httpx.WriteJSON(w, http.StatusOK, api.Logout{
		EndSessionUrl: h.IdP.EndSessionURL(h.PublicURL.String() + "/"),
	})
}

// GetSession implements api.ServerInterface.
func (h *Handlers) GetSession(w http.ResponseWriter, r *http.Request) {
	p, ok := RequirePrincipal(w, r, h.Cookies)
	if !ok {
		return
	}
	h.Cookies.renewSession(w, r, p.Session.ExpiresAt)
	held, err := AdminPermissionsOf(r.Context(), h.Users, p.User)
	if err != nil {
		httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusServiceUnavailable, Code: httpx.CodeUnavailable,
			Detail: "The session cannot be read right now."})
		return
	}
	admin := make([]api.AdminPermission, len(held))
	for i, perm := range held {
		admin[i] = api.AdminPermission(perm)
	}
	httpx.WriteJSON(w, http.StatusOK, api.Session{
		User: api.User{
			Id:            p.User.ID.Bytes,
			Email:         p.User.Email,
			EmailVerified: p.User.EmailVerified,
			DisplayName:   p.User.DisplayName,
		},
		Permissions: api.Permissions{
			CreateWorkspaces: slices.Contains(held, AdminWorkspaces), UploadFiles: h.MaxFileSize > 0, MaxFileSize: h.MaxFileSize, Ai: &h.AI,
			SystemAdmin: &p.User.IsAdmin, Admin: &admin,
		},
		CreatedAt:          p.Session.CreatedAt,
		ExpiresAt:          p.Session.ExpiresAt,
		IdleTimeoutSeconds: int(h.Sessions.IdleTimeout / time.Second),
		AccountUrl:         h.accountURL(),
	})
}

func (h *Handlers) redirectSigninError(w http.ResponseWriter, r *http.Request, code, returnTo string) {
	q := url.Values{"error": {code}}
	if returnTo != "/" {
		q.Set("return_to", returnTo)
	}
	http.Redirect(w, r, h.PublicURL.String()+"/signin?"+q.Encode(), http.StatusFound)
}

func (h *Handlers) clientInfo(r *http.Request) ClientInfo {
	return ClientInfo{UserAgent: r.UserAgent(), IP: ClientIP(r, h.TrustProxy)}
}

// SafeReturnPath returns p if it is a path inside the app, otherwise "/".
// It rejects absolute and scheme-relative URLs ("//evil.example",
// "/\evil.example"), which browsers would treat as another origin.
func SafeReturnPath(p string) string {
	if len(p) > 2048 || !strings.HasPrefix(p, "/") || strings.HasPrefix(p, "//") ||
		strings.ContainsAny(p, "\\\x00\r\n\t") {
		return "/"
	}
	u, err := url.Parse(p)
	if err != nil || u.Scheme != "" || u.Host != "" || u.User != nil {
		return "/"
	}
	return p
}

func deref(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}
