// SPDX-License-Identifier: AGPL-3.0-only

// Package audit records security-relevant actions: who did what, when, to
// which object (UX plan: every S2/S3 action is audited).
package audit

import (
	"context"
	"encoding/json"
	"log/slog"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/Cenacle-TR/cenacle/server/internal/store"
)

// Actions.
const (
	SessionEnded      = "session.ended"
	SessionsEndedAll  = "sessions.ended_all"
	SessionsEndedByID = "sessions.ended_by_identity_provider"

	WorkspaceCreated       = "workspace.created"
	WorkspaceRenamed       = "workspace.renamed"
	WorkspaceRoleChanged   = "workspace.role_changed"
	WorkspaceMemberRemoved = "workspace.member_removed"
	WorkspaceLeft          = "workspace.left"
	InviteCreated          = "invite.created"
	InviteRevoked          = "invite.revoked"
	InviteAccepted         = "invite.accepted"

	ChannelCreated       = "channel.created"
	ChannelUpdated       = "channel.updated"
	ChannelArchived      = "channel.archived"
	ChannelUnarchived    = "channel.unarchived"
	ChannelMemberAdded   = "channel.member_added"
	ChannelMemberRemoved = "channel.member_removed"
	ChannelRoleChanged   = "channel.role_changed"
	MessageRemoved       = "message.removed_by_manager"

	BotCreated      = "bot.created"
	BotDisabled     = "bot.disabled"
	BotEnabled      = "bot.enabled"
	BotTokenCreated = "bot.token_created" //nolint:gosec // an event name, not a credential
	BotTokenRevoked = "bot.token_revoked" //nolint:gosec // an event name, not a credential
	WebhookCreated  = "bot.webhook_created"
	WebhookDeleted  = "bot.webhook_deleted"
	BotTokenRotated = "bot.token_rotated" //nolint:gosec // an event name, not a credential
	// A bot switched to or from socket mode (ADR 0061).
	BotSocketModeChanged = "bot.socket_mode_changed"
	// Assistants over MCP (ADR 0056).
	AssistantTokenCreated = "assistant.token_created" //nolint:gosec // an event name, not a credential
	AssistantTokenRevoked = "assistant.token_revoked" //nolint:gosec // an event name, not a credential
	AssistantsChanged     = "assistant.policy_changed"
	// Personal access tokens (ADR 0061).
	PersonalTokenCreated  = "personal_token.created" //nolint:gosec // an event name, not a credential
	PersonalTokenRevoked  = "personal_token.revoked" //nolint:gosec // an event name, not a credential
	PersonalTokensChanged = "personal_token.policy_changed"
	// Drafts kept on the server (ADR 0063).
	SyncedDraftsChanged = "draft.policy_changed"
	// OAuth apps (ADR 0061).
	OAuthAppChanged      = "instance.oauth_app_changed"
	OAuthAppAllowed      = "oauth.app_allowed"
	OAuthAppDisconnected = "oauth.app_disconnected"
	CommandCreated       = "bot.command_created"
	BotFeaturesChanged   = "bot.features_changed"
	AgentCreated         = "agent.created"
	AgentChanged         = "agent.changed"
	CommandDeleted       = "bot.command_deleted"
	SubscribedTo         = "bot.subscription_created"
	GroupMappingSet      = "workspace.group_mapping_set"
	UITextsChanged       = "ui_texts.changed"
	GroupMappingDeleted  = "workspace.group_mapping_deleted"
	ChannelGroupsSet     = "channel.groups_set"
	// A group's name changed at Cenacle ID (ADR 0046): its mappings followed,
	// gave way to a mapping of the new name, or wait for an administrator.
	GroupMappingRenamed     = "workspace.group_mapping_renamed"
	GroupMappingMerged      = "workspace.group_mapping_merged"
	GroupMappingNeedsReview = "workspace.group_mapping_needs_review"
	ChannelGroupRenamed     = "channel.group_renamed"
	ChannelGroupMerged      = "channel.group_merged"
	ChannelGroupNeedsReview = "channel.group_needs_review"
	Unsubscribed            = "bot.subscription_deleted"

	SlowModeChanged                = "channel.slow_mode_changed"
	MemberTimedOut                 = "workspace.member_timed_out"
	ReportResolved                 = "moderation.report_resolved"
	AutomodRuleChanged             = "moderation.automod_rule_changed"
	DLPRuleChanged                 = "compliance.dlp_rule_changed"
	WelcomeChanged                 = "workspace.welcome_changed"
	BannerChanged                  = "instance.banner_changed"
	TermsChanged                   = "instance.terms_changed"
	PlaybookChanged                = "playbook.changed"
	FormChanged                    = "form.changed"
	WorkflowChanged                = "workflow.changed"
	TabDeleted                     = "tab.deleted"
	ComplianceChanged              = "compliance.changed"
	MemberAttributesChanged        = "member.attributes_changed"
	LegalHoldChanged               = "legal_hold.changed"
	MessagesExported               = "messages.exported"
	AIChanged                      = "ai.changed"
	AIConsentChanged               = "ai.consent_changed"
	FederationChanged              = "federation.changed"
	WebAppChanged                  = "instance.web_app_changed"
	MentionGroupChanged            = "mention_group.changed"
	EditHistoryChanged             = "workspace.edit_history_changed"
	PersistentNotificationsChanged = "workspace.persistent_notifications_changed"
	ReadReceiptsChanged            = "workspace.read_receipts_changed"
	SessionsEndedByAdmin           = "admin.sessions_ended"
	BotDisabledByAdmin             = "admin.bot_disabled"
	NotificationPolicyChanged      = "instance.notification_policy_changed"
	SoundDefaultsChanged           = "instance.sound_defaults_changed"
	SoundDefaultsApplied           = "instance.sound_defaults_applied"
	PermissionsChanged             = "workspace.permissions_changed"
	ChannelModerationChanged       = "channel.moderation_changed"
	SessionPolicyChanged           = "instance.session_policy_changed"
	FederationPolicyChanged        = "instance.federation_policy_changed"
	FederationRefused              = "federation.refused"
	GuestLinkCreated               = "guest_link.created"
	GuestLinkRevoked               = "guest_link.revoked"
	GuestLinkJoined                = "guest_link.joined"
	E2EEnabled                     = "channel.e2e_enabled"
	E2EDeviceAdded                 = "user.e2e_device_added"
	E2EDeviceRevoked               = "user.e2e_device_revoked"
	E2EEscrowChanged               = "instance.e2e_escrow_changed"
	E2EEscrowOpened                = "instance.e2e_escrow_opened"
	AuditExported                  = "instance.audit_exported"
	AuditStreamChanged             = "instance.audit_stream_changed"
	MailServerChanged              = "instance.mail_server_changed"
	InfoBarrierChanged             = "instance.info_barrier_changed"
	AdminRoleChanged               = "instance.admin_role_changed"
	UserDataExported               = "admin.user_data_exported"
	UserErased                     = "admin.user_erased"
	SpillageReported               = "spillage.reported"
	SpillageDecided                = "spillage.decided"
	SpillageReviewersChanged       = "spillage.reviewers_changed"
	ArchiveExported                = "compliance.archive_exported"
	ArchiveScheduleChanged         = "compliance.archive_schedule_changed"
)

// Event is one entry; Workspace is the zero UUID for account events.
type Event struct {
	Actor      pgtype.UUID
	Workspace  pgtype.UUID
	Action     string
	TargetType string
	TargetID   string
	IP         string
	Detail     map[string]any
}

// Log writes events. A failed write is logged, never returned: the action it
// describes has already happened.
type Log struct {
	Queries interface {
		InsertAuditEvent(ctx context.Context, arg store.InsertAuditEventParams) error
	}
	Logger *slog.Logger
}

// Record writes an event.
func (l *Log) Record(ctx context.Context, e Event) {
	if l == nil {
		return
	}
	detail := []byte("{}")
	if e.Detail != nil {
		if b, err := json.Marshal(e.Detail); err == nil {
			detail = b
		}
	}
	if err := l.Queries.InsertAuditEvent(ctx, store.InsertAuditEventParams{
		ActorID: e.Actor, WorkspaceID: e.Workspace, Action: e.Action,
		TargetType: e.TargetType, TargetID: e.TargetID, IpAddress: e.IP, Detail: detail,
	}); err != nil {
		l.Logger.ErrorContext(ctx, "audit event not recorded", "action", e.Action, "error", err)
	}
}
