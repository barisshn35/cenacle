// SPDX-License-Identifier: AGPL-3.0-only
import {
  createRootRoute,
  createRoute,
  createRouter,
  lazyRouteComponent,
  notFound,
  redirect,
} from '@tanstack/react-router';
import { isUnauthenticated } from '@cenacle/core/api';
import type { ResolvedDensity, ResolvedTheme } from '@cenacle/ui/theme';
import { RootLayout } from './root';
import { AppShell } from './shell/app-shell';
import { NotFound } from './not-found';
import { RequireSession } from './auth/require-session';
import { sessionEnded } from './auth/browser-data';
import { SigninPage } from './auth/signin';
import { sessionQuery, signinSearchFor, validateSigninSearch } from './auth/session';
import { queryClient } from './query-client';
import { ChannelIndex } from './chat/channel-index';
import { InvitePage } from './chat/invite-page';
import { GuestPage } from './chat/guest-links';
import { ConsentPage } from './oauth/consent-page';
import { validateConsentSearch } from './oauth/oauth';

const rootRoute = createRootRoute({
  component: RootLayout,
  notFoundComponent: NotFound,
});

// Everything below this pathless layout needs a session. Without one the
// router goes to /signin before rendering; other failures (server down) are
// shown by RequireSession with a retry.
const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'app',
  beforeLoad: async ({ location }) => {
    try {
      await queryClient.ensureQueryData(sessionQuery);
    } catch (err) {
      if (isUnauthenticated(err)) {
        // No session (any more): what was kept for one goes first.
        await sessionEnded();
        throw redirect({ to: '/signin', search: signinSearchFor(location.href), replace: true });
      }
    }
  },
  component: RequireSession,
});

const indexRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/',
  component: ChannelIndex,
});

const workspaceRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/w/$workspaceId',
  component: ChannelIndex,
});

const inviteRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/invite/$token',
  component: InvitePage,
});

// An app's request for access (ADR 0061), answered by the signed-in person.
const consentRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/oauth/consent',
  validateSearch: validateConsentSearch,
  component: ConsentPage,
});

export interface ChannelSearch {
  /** A message to bring into view (a link to a message). */
  m?: string;
  /** The open tab (a canvas or a list) instead of the messages. */
  tab?: string;
  /** A page of the open canvas tab (ADR 0069). */
  page?: string;
}

const channelRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/c/$channelId',
  validateSearch: (s: Record<string, unknown>): ChannelSearch => ({
    m: typeof s.m === 'string' && /^[0-9a-f-]{36}$/.test(s.m) ? s.m : undefined,
    // A tab's id, or "home": an app's page in the conversation with it.
    tab: typeof s.tab === 'string' && /^([0-9a-f-]{36}|home)$/.test(s.tab) ? s.tab : undefined,
    page: typeof s.page === 'string' && /^[0-9a-f-]{36}$/.test(s.page) ? s.page : undefined,
  }),
  component: AppShell,
});

// Views across channels, in the app shell: /threads, /activity, /saved, /unreads,
// /events, /playbooks.
const homeRoutes = (
  [
    'today',
    'pages',
    'threads',
    'activity',
    'saved',
    'drafts',
    'unreads',
    'tasks',
    'events',
    'playbooks',
    'workflows',
    'compliance',
    'ask',
    'federation',
  ] as const
).map((view) =>
  createRoute({
    getParentRoute: () => appRoute,
    path: `/${view}`,
    component: AppShell,
  }),
);

// The calendar (ADR 0054); ?meeting= opens one meeting (e-mails link to it).
const calendarRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/calendar',
  validateSearch: (s: Record<string, unknown>): { meeting?: string } => ({
    meeting:
      typeof s.meeting === 'string' && /^[0-9a-f-]{36}$/.test(s.meeting) ? s.meeting : undefined,
  }),
  component: AppShell,
});

const meetingRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/meetings/$meetingId',
  beforeLoad: ({ params }) => {
    throw redirect({ to: '/calendar', search: { meeting: params.meetingId }, replace: true });
  },
});

const guestRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/guest/$token',
  component: GuestPage,
});

const signinRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/signin',
  validateSearch: validateSigninSearch,
  component: SigninPage,
});

export interface GallerySearch {
  theme?: ResolvedTheme;
  density?: ResolvedDensity;
}

// The component gallery exists only in development. In production builds
// import.meta.env.DEV is false, so the lazy import below is removed by the
// bundler and the route answers "not found".
const galleryRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/dev/gallery',
  validateSearch: (s: Record<string, unknown>): GallerySearch => ({
    theme: s.theme === 'light' || s.theme === 'dark' ? s.theme : undefined,
    density: s.density === 'compact' || s.density === 'comfortable' ? s.density : undefined,
  }),
  beforeLoad: () => {
    if (!import.meta.env.DEV) throw notFound();
  },
  component: import.meta.env.DEV
    ? lazyRouteComponent(() => import('../dev/gallery'), 'Gallery')
    : NotFound,
});

export const router = createRouter({
  routeTree: rootRoute.addChildren([
    appRoute.addChildren([
      indexRoute,
      workspaceRoute,
      inviteRoute,
      consentRoute,
      channelRoute,
      calendarRoute,
      meetingRoute,
      ...homeRoutes,
    ]),
    signinRoute,
    guestRoute,
    galleryRoute,
  ]),
  defaultPreload: 'intent',
});

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
