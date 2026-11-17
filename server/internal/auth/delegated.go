// SPDX-License-Identifier: AGPL-3.0-only

package auth

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"slices"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/Cenacle-TR/cenacle/server/internal/httpx"
)

// Delegated tokens (ADR 0061): a person's own personal access tokens and the
// access tokens of the apps they authorized act as that person on the API,
// within their scopes, but never manage sign-in, tokens, keys or the
// administration.

// PersonalTokenPrefix starts every personal access token, so it is
// recognizable in logs and secret scanners.
const PersonalTokenPrefix = "cnu_"

// Scopes of delegated tokens.
const (
	// ScopeRead allows reading (GET and HEAD) only.
	ScopeRead = "read"
	// ScopeWrite allows every request a delegated token may make.
	ScopeWrite = "write"
)

// Kinds of delegated tokens.
const (
	TokenPersonal = "personal"
	TokenOAuth    = "oauth"
)

// Problem codes of delegated tokens.
const (
	CodeTokenNotAllowed = "token_not_allowed"
	CodeTokenScope      = "token_scope"
	CodeAdminToken      = "admin_token"
)

// DelegatedPrincipal is the token behind a request made for a person.
type DelegatedPrincipal struct {
	Kind    string
	TokenID [16]byte
	// AppID is the app of an OAuth token (zero for personal tokens).
	AppID  [16]byte
	Name   string
	Scopes []string
}

// NewPersonalToken returns a new personal access token and its hash.
func NewPersonalToken() (string, []byte) {
	token, _ := newToken()
	token = PersonalTokenPrefix + token
	return token, hashToken(token)
}

func isPersonalToken(token string) bool { return strings.HasPrefix(token, PersonalTokenPrefix) }

// authenticatePersonal resolves a personal access token: its person, acting
// through it.
func (s *Sessions) authenticatePersonal(ctx context.Context, token string) (Principal, error) {
	if len(token) != len(PersonalTokenPrefix)+43 {
		return Principal{}, ErrNoSession
	}
	row, err := s.Queries.GetActivePersonalToken(ctx, hashToken(token))
	if errors.Is(err, pgx.ErrNoRows) {
		return Principal{}, ErrNoSession
	}
	if err != nil {
		return Principal{}, fmt.Errorf("get personal token: %w", err)
	}
	if err := s.Queries.TouchPersonalToken(ctx, row.PersonalToken.ID); err != nil {
		return Principal{}, fmt.Errorf("touch personal token: %w", err)
	}
	return Principal{User: row.User, Delegated: &DelegatedPrincipal{
		Kind: TokenPersonal, TokenID: row.PersonalToken.ID.Bytes, Name: row.PersonalToken.Name,
		Scopes: row.PersonalToken.Scopes,
	}}, nil
}

// delegatedDenied are what delegated tokens never reach: signing in and out,
// sessions, tokens and authorized apps, encryption keys, calls (they need a
// device's session), bot management, the administration, accepting terms or
// invitations, exporting all of one's data, and the real-time connection.
var delegatedDenied = []*regexp.Regexp{
	regexp.MustCompile(`^/api/(admin|auth|sessions|oauth|bots|ws|guest-links)(/|$)`),
	regexp.MustCompile(`^/api/session$`),
	regexp.MustCompile(`^/api/mcp$`),
	regexp.MustCompile(`^/api/me/(assistants|assistant-drafts|tokens|apps|export|ai|push-subscriptions|calendar-feed)(/|$)`),
	regexp.MustCompile(`^/api/terms/accept$`),
	regexp.MustCompile(`^/api/invites/[^/]+/accept$`),
	regexp.MustCompile(`/(e2e|calls)(/|$)`),
}

// RestrictDelegated keeps personal and OAuth tokens to what they may do: no
// denied address, and only reading without the write scope.
func RestrictDelegated(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p, ok := PrincipalFrom(r.Context())
		if !ok || p.Delegated == nil {
			next.ServeHTTP(w, r)
			return
		}
		for _, re := range delegatedDenied {
			if re.MatchString(r.URL.Path) {
				httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusForbidden, Code: CodeTokenNotAllowed,
					Detail: "Tokens cannot use this operation; sign in to Cenacle for it."})
				return
			}
		}
		if r.Method != http.MethodGet && r.Method != http.MethodHead && !slices.Contains(p.Delegated.Scopes, ScopeWrite) {
			httpx.WriteProblem(w, r, httpx.Problem{Status: http.StatusForbidden, Code: CodeTokenScope,
				Detail: "The token lacks the write scope."})
			return
		}
		next.ServeHTTP(w, r)
	})
}
