// SPDX-License-Identifier: AGPL-3.0-only

// Package policy holds the membership rules every path shares: who joins a
// workspace as a guest, who may enter a channel (access rules, information
// barriers), and whom a guest may see. Handlers, the directory and the realtime layer ask here
// rather than deciding on their own.
package policy

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/Cenacle-TR/cenacle/server/internal/api"
	"github.com/Cenacle-TR/cenacle/server/internal/store"
)

// Guest is the workspace role of people who see only the channels they are
// added to and the people in them.
const Guest = "guest"

// IsGuest reports whether a person is a guest wherever they are: guests of the
// directory, people who came by a guest link and people of federated servers.
// The same rule is spelled out in SQL by AddAllUsersToWorkspace.
func IsGuest(u store.User) bool {
	return u.DirectoryRole.String == Guest || u.GuestLinkID.Valid || u.AuthService == "remote"
}

// JoinRole is the workspace role a person gets when joining with role: guests
// stay guests whatever the way in.
func JoinRole(u store.User, role string) string {
	if IsGuest(u) {
		return Guest
	}
	return role
}

// Rules are a channel's access rules (none: open to every member).
func Rules(c store.Channel) []api.AccessRule {
	out := []api.AccessRule{}
	_ = json.Unmarshal(c.AccessRules, &out)
	return out
}

// Attributes are a member's workspace attributes.
func Attributes(raw []byte) map[string]string {
	out := map[string]string{}
	_ = json.Unmarshal(raw, &out)
	return out
}

// Meets reports whether attributes meet rules: a member needs one of the
// values of every rule (case does not matter).
func Meets(rules []api.AccessRule, attrs map[string]string) bool {
	for _, rule := range rules {
		v := strings.ToLower(strings.TrimSpace(attrs[rule.Key]))
		if v == "" || !slices.ContainsFunc(rule.Values, func(x string) bool { return strings.ToLower(x) == v }) {
			return false
		}
	}
	return true
}

// AttributeSource is what the access rules read.
type AttributeSource interface {
	GetMemberAttributes(ctx context.Context, arg store.GetMemberAttributesParams) ([]byte, error)
}

// BarrierSource is what the information barriers read.
type BarrierSource interface {
	BarrierToMembers(ctx context.Context, arg store.BarrierToMembersParams) (bool, error)
	BarrierAmong(ctx context.Context, userIds []pgtype.UUID) (bool, error)
}

// EntrySource is what Qualifies reads.
type EntrySource interface {
	AttributeSource
	BarrierSource
}

// Why a user may not enter a channel.
const (
	// NoAccessRules: the channel's access rules (attributes) leave them out.
	NoAccessRules = "access_rules"
	// NoBarrier: an information barrier separates them from a member.
	NoBarrier = "information_barrier"
)

// Entry says why a user may not enter a channel ("" when they may): its
// access rules, then the information barriers (ADR 0059). Every path that
// makes someone a member of an existing channel asks it, or Qualifies.
func Entry(ctx context.Context, q EntrySource, c store.Channel, user pgtype.UUID) (string, error) {
	if rules := Rules(c); len(rules) > 0 {
		raw, err := q.GetMemberAttributes(ctx, store.GetMemberAttributesParams{WorkspaceID: c.WorkspaceID, UserID: user})
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return "", err
		}
		if !Meets(rules, Attributes(raw)) {
			return NoAccessRules, nil
		}
	}
	if barred, err := Barred(ctx, q, c, user); err != nil || barred {
		return NoBarrier, err
	}
	return "", nil
}

// Qualifies reports whether a user may enter a channel (see Entry).
func Qualifies(ctx context.Context, q EntrySource, c store.Channel, user pgtype.UUID) (bool, error) {
	why, err := Entry(ctx, q, c, user)
	return why == "" && err == nil, err
}

// Barred reports whether an information barrier keeps a user out of a
// channel: a conversation or private channel where someone of the other side
// is a member. Public and announcement channels are open to the whole
// workspace to read, so barriers do not apply there.
func Barred(ctx context.Context, q BarrierSource, c store.Channel, user pgtype.UUID) (bool, error) {
	if c.Visibility != "private" && c.Kind != "direct" && c.Kind != "group" {
		return false, nil
	}
	return q.BarrierToMembers(ctx, store.BarrierToMembersParams{ChannelID: c.ID, UserID: user})
}

// BarredAmong reports whether an information barrier separates any two of
// these people (a conversation they would share).
func BarredAmong(ctx context.Context, q BarrierSource, users []pgtype.UUID) (bool, error) {
	if len(users) < 2 {
		return false, nil
	}
	return q.BarrierAmong(ctx, users)
}

// PeopleSource is what VisiblePeople reads.
type PeopleSource interface {
	PeopleSharingChannels(ctx context.Context, arg store.PeopleSharingChannelsParams) ([]pgtype.UUID, error)
}

// VisiblePeople is whom a member with a workspace role may see in the
// workspace: nil (no limit) for everyone but guests, who see themselves and
// the people sharing a channel with them. Every read that discloses people
// (lists, profiles, presence, events, groups) filters by it.
func VisiblePeople(ctx context.Context, q PeopleSource, ws pgtype.UUID, user pgtype.UUID, role string) (map[pgtype.UUID]bool, error) {
	if role != Guest {
		return nil, nil
	}
	ids, err := q.PeopleSharingChannels(ctx, store.PeopleSharingChannelsParams{WorkspaceID: ws, UserID: user})
	if err != nil {
		return nil, err
	}
	out := map[pgtype.UUID]bool{user: true}
	for _, id := range ids {
		out[id] = true
	}
	return out, nil
}
