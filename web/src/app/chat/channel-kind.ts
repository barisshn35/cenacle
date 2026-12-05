// SPDX-License-Identifier: AGPL-3.0-only
import {
  LockIcon,
  MegaphoneIcon,
  NewspaperIcon,
  UserIcon,
  UsersIcon,
  type LucideIcon,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { BubbleIcon } from './channel-icon';
import type { Channel } from './data';

/** The icon and name of a channel's kind; `long` names a public channel as such. */
export function useChannelKind(
  channel: Pick<Channel, 'kind' | 'visibility'>,
  long = false,
): [LucideIcon | typeof BubbleIcon, string] {
  const { t } = useTranslation();
  return channel.kind === 'announcement'
    ? [MegaphoneIcon, t('channels.kinds.announcement')]
    : channel.kind === 'direct'
      ? [UserIcon, t('channels.kinds.direct')]
      : channel.kind === 'group'
        ? [UsersIcon, t('channels.kinds.group')]
        : channel.kind === 'forum'
          ? [NewspaperIcon, t('channels.kinds.forum')]
          : channel.visibility === 'private'
            ? [LockIcon, t('channels.kinds.private')]
            : [BubbleIcon, t(long ? 'channels.kinds.public' : 'channels.kinds.standard')];
}
