// SPDX-License-Identifier: AGPL-3.0-only

package auth

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/jackc/pgx/v5"
)

// Prefixes of the secrets of OAuth apps (ADR 0061), recognizable in logs and
// secret scanners.
const (
	OAuthAccessPrefix  = "cno_"
	OAuthRefreshPrefix = "cnr_"
	OAuthSecretPrefix  = "cnc_"
)

// NewSecret returns a random secret with prefix and its hash (OAuth codes,
// tokens and client secrets).
func NewSecret(prefix string) (string, []byte) {
	token, _ := newToken()
	token = prefix + token
	return token, hashToken(token)
}

func isOAuthAccessToken(token string) bool { return strings.HasPrefix(token, OAuthAccessPrefix) }

// authenticateOAuth resolves an app's access token: the person who allowed
// the app, acting through it within what the app may still ask for.
func (s *Sessions) authenticateOAuth(ctx context.Context, token string) (Principal, error) {
	if len(token) != len(OAuthAccessPrefix)+43 {
		return Principal{}, ErrNoSession
	}
	row, err := s.Queries.GetActiveOAuthToken(ctx, hashToken(token))
	if errors.Is(err, pgx.ErrNoRows) {
		return Principal{}, ErrNoSession
	}
	if err != nil {
		return Principal{}, fmt.Errorf("get oauth token: %w", err)
	}
	if err := s.Queries.TouchOAuthGrant(ctx, row.OauthToken.GrantID); err != nil {
		return Principal{}, fmt.Errorf("touch oauth grant: %w", err)
	}
	// An app whose scopes were narrowed keeps only what it may still have.
	scopes := slices.DeleteFunc(slices.Clone(row.OauthToken.Scopes), func(s string) bool {
		return !slices.Contains(row.AppScopes, s)
	})
	return Principal{User: row.User, Delegated: &DelegatedPrincipal{
		Kind: TokenOAuth, TokenID: row.OauthToken.ID.Bytes, AppID: row.AppID.Bytes, Name: row.AppName,
		Scopes: scopes,
	}}, nil
}
