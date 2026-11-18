// SPDX-License-Identifier: AGPL-3.0-only
import {
  app,
  BrowserWindow,
  protocol,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  net,
  Notification,
  session,
  shell,
  Tray,
  type IpcMainInvokeEvent,
  type Session,
  type WebContents,
} from 'electron';
import { existsSync } from 'node:fs';
import { join, normalize as normalizePath, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  bindShortcuts,
  chromeOptions,
  framedWindow,
  isBarColor,
  localBarColors,
  type BarColors,
} from './chrome.js';
import { fill, language, setupLanguage, t } from './i18n.js';
import { deepLinkTarget, hardenSession, originOf, returnPath } from './security.js';
import { check, normalize, privacyUrlOf, type PairError } from './server.js';
import { signIn } from './signin.js';
import { setUpSpellChecking } from './spellcheck.js';
import {
  canKeepSession,
  clearToken,
  loadConfig,
  loadToken,
  remember,
  saveConfig,
  saveToken,
  type Config,
  type ServerEntry,
} from './store.js';
import { linkServer, MAX_SERVERS, withServer, withoutServer } from './servers.js';
import { NO_POLICY, readPolicy, type Policy } from './policy.js';
import { setupDialogs, showDialog } from './dialog.js';
import { moveLegacyData } from './legacy-data.js';
import { checkForUpdates, setupUpdates } from './updater.js';
import { mediaPermissions } from './media.js';

const root = join(__dirname, '..');
const assets = join(root, 'assets');

/**
 * The app's own pages (pairing, offline) come from its archive through a
 * scheme of its own: file:// has no extra rights in this app (Electron fuse
 * GrantFileProtocolExtraPrivileges is off).
 */
const LOCAL_SCHEME = 'cenacle-app';
const LOCAL_ORIGIN = `${LOCAL_SCHEME}://local`;
protocol.registerSchemesAsPrivileged([
  { scheme: LOCAL_SCHEME, privileges: { standard: true, secure: true } },
]);

/**
 * A paired server's window (ADR 0062). Every server has one, made when the
 * app starts, so notifications and the badge come from all of them; only the
 * active server's window is shown.
 */
interface ServerWindow {
  win: BrowserWindow;
  /** The page has painted once (the window can be shown without a flash). */
  ready: boolean;
  badge: number;
  bar: BarColors;
  signingIn: boolean;
  retry: NodeJS.Timeout | null;
}

let config: Config;
let policy: Policy = NO_POLICY;
/** The organization's server (policy), as an origin. */
let policyOrigin: string | null = null;
const windows = new Map<string, ServerWindow>();
/** The server of each server window's page (by its WebContents' id). */
const windowServer = new Map<number, string>();
let local: BrowserWindow | null = null;
let localPage: 'pair' | 'offline' | null = null;
let tray: Tray | null = null;
let quitting = false;
let externalCount = 0;
let toldNotKept = !!process.env.CENACLE_DESKTOP_DATA;

// Tests (and people with several profiles) keep the app's data elsewhere.
if (process.env.CENACLE_DESKTOP_DATA) app.setPath('userData', process.env.CENACLE_DESKTOP_DATA);
else moveLegacyData(app.getPath('appData'), app.getPath('userData'));

// The server sees which app it talks to (the devices list names it).
app.userAgentFallback = `${app.userAgentFallback} CenacleDesktop/${app.getVersion()}`;
// An MSIX package (Microsoft Store) has its identity, links and notifications
// from its manifest; setting them here would break its notifications.
if (!process.windowsStore) app.setAppUserModelId('org.cenacle.desktop');

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    const link = argv.find((a) => a.startsWith('cenacle://'));
    if (link) openDeepLink(link);
    showMain();
  });
  void app.whenReady().then(start);
}

if (!process.windowsStore) app.setAsDefaultProtocolClient('cenacle');

// Nothing runs in this app that the app did not load itself.
app.on('web-contents-created', (_e, contents) => {
  contents.on('will-attach-webview', (event) => event.preventDefault());
});

app.on('before-quit', () => {
  quitting = true;
});
app.on('window-all-closed', () => {
  if (!config?.closeToTray || !tray) app.quit();
});

function serveLocalPages() {
  protocol.handle(LOCAL_SCHEME, (request) => {
    const url = new URL(request.url);
    // Only the pages and their assets; nothing outside the app's own files.
    const path = normalizePath(join(root, decodeURIComponent(url.pathname)));
    const allowed = [join(root, 'dist', 'pages') + sep, join(root, 'assets') + sep];
    if (url.host !== 'local' || !allowed.some((dir) => path.startsWith(dir)))
      return new Response('Not found', { status: 404 });
    return net.fetch(pathToFileURL(path).toString());
  });
}

async function start() {
  // Before any window: the dictionaries come with the app, none is downloaded.
  setUpSpellChecking();
  setupLanguage();
  serveLocalPages();
  setupDialogs({
    origin: LOCAL_ORIGIN,
    preload: join(__dirname, 'dialog-preload.js'),
    lang: language,
  });
  config = loadConfig();
  applyPolicy();
  saveConfig(config);
  createTray();
  // No menu bar: its actions live in the app (Settings, This app) and the tray.
  Menu.setApplicationMenu(null);
  registerIpc();
  nativeTheme.on('updated', () => {
    if (local && !local.isDestroyed()) local.setTitleBarOverlay(localBarColors());
    for (const w of framed) if (!w.isDestroyed()) w.setTitleBarOverlay(localBarColors());
  });
  // Every server loads (notifications come from all); the active one shows.
  for (const s of config.servers) ensureWindow(s.origin);
  if (config.active) activate(config.active);
  else showPairing();
  setupUpdates(updateServer, () => activeWindow() ?? local, updatesOn());
  const link = process.argv.find((a) => a.startsWith('cenacle://'));
  if (link) openDeepLink(link);
}

/**
 * The organization's server (enterprise deployment): it pairs the app on the
 * first start, and when locked is the only server.
 */
function applyPolicy() {
  policy = readPolicy();
  if (!policy.server) return;
  const n = normalize(policy.server);
  if ('error' in n) {
    policy = { ...policy, server: '' };
    return;
  }
  policyOrigin = n.origin;
  if (policy.lockServer) {
    for (const s of config.servers) {
      if (s.origin === n.origin) continue;
      // Other servers' sessions and data go.
      clearToken(s);
      void session.fromPartition(s.partition).clearStorageData();
      void session.fromPartition(s.idPartition).clearStorageData();
    }
    const kept = config.servers.filter((s) => s.origin === n.origin);
    config = withServer({ ...config, servers: kept }, n.origin);
  } else if (config.servers.length === 0) {
    config = withServer(config, n.origin);
  }
}

const serverLocked = () => !!policyOrigin && policy.lockServer;
const canAddServer = () => !serverLocked() && config.servers.length < MAX_SERVERS;

/** Updates come from the organization's server, else the first one added. */
const updateServer = () => policyOrigin ?? config.servers[0]?.origin ?? null;

/**
 * The app updates itself unless the Microsoft Store does (MSIX), the
 * organization deploys updates (policy), or it was installed from the MSI,
 * which organizations deploy and update themselves.
 */
const updatesOn = () =>
  app.isPackaged &&
  !process.windowsStore &&
  !policy.disableUpdates &&
  !existsSync(join(process.resourcesPath, 'managed-install'));

const entry = (origin: string): ServerEntry | undefined =>
  config.servers.find((s) => s.origin === origin);

const activeWindow = () => (config.active ? (windows.get(config.active)?.win ?? null) : null);

function setConfig(next: Config) {
  config = next;
  saveConfig(config);
  refreshTray();
}

// --- the servers' windows ----------------------------------------------------

function appSession(origin: string): Session {
  const s = entry(origin)!;
  const ses = session.fromPartition(s.partition);
  hardenSession(ses, {
    allowNotifications: true,
    media: mediaPermissions({
      window: () => windows.get(origin)?.win ?? null,
      server: () => origin,
      signedIn: () => {
        const e = entry(origin);
        return !!e && !!loadToken(e);
      },
    }),
  });
  // The session token goes along with every request to its server, added
  // here: the pages never see it, so a script in them cannot take it. Each
  // server's pages have a session of their own and only its token.
  ses.webRequest.onBeforeSendHeaders({ urls: [`${origin}/*`] }, (details, callback) => {
    const e = entry(origin);
    const token = e ? loadToken(e) : null;
    const headers = { ...details.requestHeaders };
    if (token) headers.Authorization = `Bearer ${token}`;
    callback({ requestHeaders: headers });
  });
  return ses;
}

/** The window of a server, made (and loading, hidden) when it has none. */
function ensureWindow(origin: string): ServerWindow {
  const known = windows.get(origin);
  if (known) return known;
  const w: ServerWindow = {
    win: createMainWindow(origin),
    ready: false,
    badge: 0,
    // Until the page says its colors: the sidebar's Forest.
    bar: { color: '#14342b', symbolColor: '#f3eee2' },
    signingIn: false,
    retry: null,
  };
  windows.set(origin, w);
  windowServer.set(w.win.webContents.id, origin);
  w.win.once('ready-to-show', () => {
    w.ready = true;
    if (config.active === origin && !local) w.win.show();
  });
  void w.win.loadURL(origin);
  return w;
}

/** Shows a server's window in place of the one shown. */
function activate(origin: string, path?: string) {
  const s = entry(origin);
  if (!s) return;
  const prev = config.active && config.active !== origin ? windows.get(config.active) : undefined;
  const w = ensureWindow(origin);
  if (path) void w.win.loadURL(new URL(path, origin).toString());
  setConfig(remember({ ...config, active: origin }, origin));
  localPage = null;
  local?.destroy();
  local = null;
  // The new window takes the place of the old one.
  if (prev && !prev.win.isDestroyed() && prev.win.isVisible()) {
    const maximized = prev.win.isMaximized();
    w.win.setBounds(prev.win.getNormalBounds());
    if (maximized) w.win.maximize();
    prev.win.hide();
  }
  if (w.retry) {
    showOffline(origin);
    return;
  }
  if (w.ready) {
    w.win.show();
    w.win.focus();
  }
  if (!loadToken(s)) void startSignIn(origin, path ?? '/');
}

function createMainWindow(origin: string): BrowserWindow {
  const b = config.bounds;
  const win = new BrowserWindow({
    width: b?.width ?? 1280,
    height: b?.height ?? 820,
    x: b?.x,
    y: b?.y,
    minWidth: 400,
    minHeight: 480,
    show: false,
    title: t().appName,
    icon: join(assets, 'icon.png'),
    backgroundColor: '#14342b',
    ...chromeOptions({ color: '#14342b', symbolColor: '#f3eee2' }),
    webPreferences: {
      session: appSession(origin),
      preload: join(__dirname, 'preload.js'),
      additionalArguments: [`--cenacle-version=${app.getVersion()}`],
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: true,
    },
  });
  if (b?.maximized) win.maximize();
  const id = win.webContents.id;
  bindShortcuts(win.webContents, win);
  guardNavigation(win.webContents, origin);
  win.webContents.on('did-fail-load', (_e, code, _desc, url, isMainFrame) => {
    // -3 is an aborted load (a navigation replaced it), not an outage.
    if (isMainFrame && code !== -3 && originOf(url) === origin) wentOffline(origin, url);
  });
  win.on('close', (e) => {
    if (config.active === origin) {
      const bounds = win.getNormalBounds();
      setConfig({ ...config, bounds: { ...bounds, maximized: win.isMaximized() } });
    }
    if (quitting) return;
    e.preventDefault();
    // The other servers' windows are hidden: closing the one shown either
    // keeps the app in the tray or quits it.
    if (config.closeToTray && tray) win.hide();
    else app.quit();
  });
  win.on('closed', () => {
    windowServer.delete(id);
    if (windows.get(origin)?.win === win) windows.delete(origin);
  });
  return win;
}

/** The name the web app gives the call's own window. */
const CALL_WINDOW = 'cenacle-call';

/**
 * Keeps a server's window on its server. Its own pages stay; files are
 * saved; its Cenacle ID's pages and other web sites open in windows of their
 * own inside the app; e-mail addresses go to the mail program.
 */
function guardNavigation(contents: WebContents, server: string) {
  contents.on('did-create-window', (child) => {
    child.webContents.on('will-navigate', (event) => event.preventDefault());
    child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  });
  contents.on('will-navigate', (event, url) => {
    if (originOf(url) === server) return;
    event.preventDefault();
    openLink(url, server);
  });
  // A page of the server that redirects elsewhere is not shown in this window
  // either (it has no address bar).
  contents.on('will-redirect', (event) => {
    if (!event.isMainFrame || originOf(event.url) === server) return;
    event.preventDefault();
    openLink(event.url, server);
  });
  contents.setWindowOpenHandler(({ url, frameName }) => {
    // The call's own window: a blank page the app draws the call into
    // itself. It shares the window's session, runs nothing of its own and
    // goes nowhere.
    if (url === 'about:blank' && frameName === CALL_WINDOW) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 1100,
          height: 720,
          minWidth: 480,
          minHeight: 360,
          autoHideMenuBar: true,
          webPreferences: {
            sandbox: true,
            contextIsolation: true,
            nodeIntegration: false,
            webSecurity: true,
          },
        },
      };
    }
    if (originOf(url) === server) {
      const path = new URL(url).pathname;
      if (path.startsWith('/api/')) contents.downloadURL(url);
      else void contents.loadURL(url);
      return { action: 'deny' };
    }
    openLink(url, server);
    return { action: 'deny' };
  });
}

/** A link from a server's pages: its Cenacle ID, or another web site. */
function openLink(url: string, server: string) {
  if (url.startsWith('mailto:')) {
    void shell.openExternal(url);
    return;
  }
  const origin = originOf(url);
  if (!origin) return;
  const s = entry(server);
  if (s && origin === s.idp) openIdentityWindow(url, s);
  else openExternalWindow(url);
}

/** The frame page of windows for others' pages (the bar with the address). */
const frameUrl = () => `${LOCAL_ORIGIN}/dist/pages/frame.html?lang=${language()}`;
/** Frame windows and the page view they hold, for the bar's buttons. */
const framed = new Set<BrowserWindow>();
const frameViews = new Map<number, Electron.WebContentsView>();

function frame(ses: Session, browse: boolean, parent?: BrowserWindow) {
  const { win, view } = framedWindow({
    session: ses,
    width: browse ? 1100 : 520,
    height: browse ? 800 : 720,
    parent,
    icon: join(assets, 'icon.png'),
    frameUrl: frameUrl(),
    framePreload: join(__dirname, 'local-preload.js'),
    browse,
  });
  framed.add(win);
  const id = win.webContents.id;
  frameViews.set(id, view);
  win.on('closed', () => {
    framed.delete(win);
    frameViews.delete(id);
  });
  return { win, view };
}

/** A server's Cenacle ID pages (account, administration), in a window of their own. */
function openIdentityWindow(url: string, server: ServerEntry) {
  const ses = session.fromPartition(server.idPartition);
  hardenSession(ses, { allowNotifications: false });
  const { win, view } = frame(ses, true);
  const idp = originOf(url)!;
  view.webContents.on('will-navigate', (event, target) => {
    const origin = originOf(target);
    // Back to the chat server ("Back to Cenacle"): show it in its window.
    if (origin === server.origin) {
      event.preventDefault();
      activate(server.origin);
      win.close();
    } else if (origin !== idp) {
      event.preventDefault();
      openLink(target, server.origin);
    }
  });
  view.webContents.setWindowOpenHandler(({ url: target }) => {
    openLink(target, server.origin);
    return { action: 'deny' };
  });
  void view.webContents.loadURL(url);
}

/**
 * Other web sites (links in messages), each in its own window with its own
 * in-memory session: no access to Cenacle's sessions, nothing kept, no
 * camera, microphone or location.
 */
function openExternalWindow(url: string) {
  const ses = session.fromPartition(`cenacle-external-${++externalCount}`);
  hardenSession(ses, { allowNotifications: false });
  const { win, view } = frame(ses, true);
  view.webContents.setWindowOpenHandler(({ url: target }) => {
    if (originOf(target)) void view.webContents.loadURL(target);
    return { action: 'deny' };
  });
  view.webContents.on('will-navigate', (event, target) => {
    if (!originOf(target)) event.preventDefault();
  });
  win.on('closed', () => {
    void ses.clearStorageData();
  });
  void view.webContents.loadURL(url);
}

async function startSignIn(origin: string, returnTo: string, theme?: 'light' | 'dark') {
  const w = windows.get(origin);
  if (!w || w.signingIn || !entry(origin)) return;
  w.signingIn = true;
  try {
    const result = await signIn({
      server: origin,
      parent: w.win,
      returnTo,
      theme,
      frame: (ses, parent) => frame(ses, false, parent),
      onIdentityProvider: (idp) => {
        if (entry(origin)?.idp === idp) return;
        setConfig({
          ...config,
          servers: config.servers.map((s) => (s.origin === origin ? { ...s, idp } : s)),
        });
      },
    });
    const s = entry(origin);
    if (!s) return; // removed meanwhile
    if ('token' in result) {
      saveToken(s, result.token);
      if (!canKeepSession() && !toldNotKept) {
        toldNotKept = true;
        void showDialog(w.win, {
          type: 'info',
          message: t().signIn.notKept,
          buttons: [t().update.ok],
        });
      }
      void w.win.loadURL(new URL(returnTo, origin).toString());
      return;
    }
    if (result.error === 'closed') return;
    const response = await showDialog(w.win, {
      type: 'warning' as const,
      message: t().signIn.failedTitle,
      detail: t().signIn.failed[result.error],
      buttons: [t().signIn.retry, t().signIn.close],
      defaultId: 0,
      cancelId: 1,
    });
    w.signingIn = false;
    if (response === 0) void startSignIn(origin, returnTo, theme);
  } finally {
    w.signingIn = false;
  }
}

async function signOut(origin: string) {
  const s = entry(origin);
  if (!s) return;
  const token = loadToken(s);
  if (token) {
    // Ends the session on the server; the app forgets it either way.
    await net
      .fetch(`${origin}/api/auth/logout`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(10_000),
      })
      .catch(() => undefined);
  }
  clearToken(s);
  await session.fromPartition(s.idPartition).clearStorageData();
  // Files and pictures seen while signed in leave the disk cache too.
  await session.fromPartition(s.partition).clearCache();
  const w = windows.get(origin);
  if (w) {
    w.badge = 0;
    updateBadge();
    void w.win.loadURL(new URL('/signin', origin).toString());
  }
}

/** Signs out of a server and forgets it with everything the app kept of it. */
async function removeServer(origin: string) {
  const s = entry(origin);
  if (!s || serverLocked()) return;
  await signOut(origin);
  await session.fromPartition(s.partition).clearStorageData();
  const w = windows.get(origin);
  if (w?.retry) clearInterval(w.retry);
  windows.delete(origin);
  w?.win.destroy();
  setConfig(withoutServer(config, origin));
  updateBadge();
  if (config.active) activate(config.active);
  else showPairing();
}

function showMain() {
  const win = local ?? activeWindow();
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function openDeepLink(link: string) {
  // cenacle://open/c/<channel>[?server=<host>] opens that place of a paired
  // server: the one named, else the one shown.
  const at = config ? linkServer(link, config.servers, config.active) : null;
  const target = at ? deepLinkTarget(at.link, at.origin) : null;
  if (!at || !target) return;
  activate(at.origin);
  void windows.get(at.origin)?.win.loadURL(target);
  showMain();
}

// --- the app's own pages: pairing and offline ----------------------------------

function localWindow(page: 'pair' | 'offline', query: Record<string, string>) {
  if (!local) {
    local = new BrowserWindow({
      width: 980,
      height: 700,
      minWidth: 400,
      minHeight: 480,
      show: false,
      title: t().appName,
      icon: join(assets, 'icon.png'),
      backgroundColor: localBarColors().color,
      ...chromeOptions(localBarColors()),
      webPreferences: {
        preload: join(__dirname, 'local-preload.js'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    local.once('ready-to-show', () => local?.show());
    bindShortcuts(local.webContents, local);
    local.webContents.on('will-navigate', (e) => e.preventDefault());
    local.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    local.on('closed', () => {
      local = null;
      // The pairing page closed while adding a server: the server shown before comes back.
      if (!quitting && localPage === 'pair' && config.active)
        windows.get(config.active)?.win.show();
    });
  }
  localPage = page;
  const url = new URL(`/dist/pages/${page}.html`, LOCAL_ORIGIN);
  for (const [k, v] of Object.entries({ ...query, lang: language() })) url.searchParams.set(k, v);
  void local.loadURL(url.toString());
  return local;
}

/** The server the pairing page shows with its privacy policy, before going on. */
let pending: { origin: string; privacy: string } | null = null;

/** The pairing page: the first server, or another one beside those paired. */
function showPairing() {
  if (config.servers.length > 0 && !canAddServer()) return;
  activeWindow()?.hide();
  localWindow('pair', {});
}

/** Back from the pairing page to the server shown before. */
function closePairing() {
  if (!config.active) return;
  localPage = null;
  local?.destroy();
  local = null;
  activate(config.active);
}

/** A server's page did not load: the offline page when it is shown, else quietly later. */
function wentOffline(origin: string, url: string) {
  const w = windows.get(origin);
  if (!w) return;
  if (w.retry) clearInterval(w.retry);
  // Tries again every 15 seconds until the server answers.
  w.retry = setInterval(() => {
    void check(origin).then((r) => {
      if ('meta' in r) retryOnline(origin, url);
    });
  }, 15_000);
  if (config.active === origin && !local) showOffline(origin);
}

function showOffline(origin: string) {
  windows.get(origin)?.win.hide();
  localWindow('offline', { host: new URL(origin).host });
}

function retryOnline(origin: string, url?: string) {
  const w = windows.get(origin);
  if (!w) return;
  if (w.retry) clearInterval(w.retry);
  w.retry = null;
  void w.win.loadURL(url ?? origin);
  if (config.active === origin) {
    localPage = null;
    local?.destroy();
    local = null;
    w.win.show();
  }
}

// --- IPC: what the pages may ask of the app -----------------------------------

/**
 * The server of a request from a server's window: only its top-level page,
 * at that server, talks to the app (null otherwise).
 */
function fromServer(e: IpcMainInvokeEvent): string | null {
  const origin = windowServer.get(e.sender.id);
  if (!origin || !entry(origin) || e.senderFrame !== e.sender.mainFrame) return null;
  return originOf(e.senderFrame?.url ?? '') === origin ? origin : null;
}

/** Only the app's own pages (loaded from its files). */
function fromLocal(e: IpcMainInvokeEvent): boolean {
  const url = e.senderFrame?.url ?? '';
  return url.startsWith(`${LOCAL_ORIGIN}/`);
}

/**
 * The servers as a menu of the app, never as data for a page: a server's
 * pages do not learn which other servers the person uses.
 */
function serverMenu(): Electron.MenuItemConstructorOptions[] {
  const items: Electron.MenuItemConstructorOptions[] = config.servers.map((s) => {
    const host = new URL(s.origin).host;
    const badge = windows.get(s.origin)?.badge ?? 0;
    return {
      label: badge > 0 ? `${host} (${badge})` : host,
      type: 'radio',
      checked: s.origin === config.active,
      click: () => activate(s.origin),
    };
  });
  if (canAddServer()) items.push({ label: t().menu.addServer, click: showPairing });
  return items;
}

function registerIpc() {
  ipcMain.handle('desktop:sign-in', (e, returnTo: unknown, theme: unknown) => {
    const origin = fromServer(e);
    const s = origin ? entry(origin) : undefined;
    if (!origin || !s) return;
    const path = returnPath(returnTo, origin);
    // A page that loaded before the sign-in finished still asks: it only
    // needs to load again with the session the app now has.
    if (loadToken(s)) {
      void windows.get(origin)?.win.loadURL(new URL(path, origin).toString());
      return;
    }
    // Servers in the background sign in when they are shown, not before.
    if (config.active !== origin) return;
    void startSignIn(origin, path, theme === 'light' || theme === 'dark' ? theme : undefined);
  });
  ipcMain.handle('desktop:sign-out', async (e) => {
    const origin = fromServer(e);
    if (origin) await signOut(origin);
  });
  // Before several servers: forget this server and pair with another.
  ipcMain.handle('desktop:change-server', async (e) => {
    const origin = fromServer(e);
    if (origin) {
      if (serverLocked()) return;
      await removeServer(origin);
      if (config.active) showPairing();
    } else if (fromLocal(e)) showPairing();
  });
  ipcMain.handle('desktop:add-server', (e) => {
    if (fromServer(e)) showPairing();
  });
  ipcMain.handle('desktop:remove-server', async (e) => {
    const origin = fromServer(e);
    if (origin) await removeServer(origin);
  });
  // The servers' menu, at a point of the page (its switcher button).
  ipcMain.handle('desktop:show-servers', (e, at: unknown) => {
    const origin = fromServer(e);
    const w = origin ? windows.get(origin) : undefined;
    if (!w) return;
    const { x, y } = (at ?? {}) as Record<string, unknown>;
    const point = (v: unknown) =>
      typeof v === 'number' && Number.isFinite(v)
        ? Math.max(0, Math.min(10_000, Math.round(v)))
        : undefined;
    Menu.buildFromTemplate(serverMenu()).popup({ window: w.win, x: point(x), y: point(y) });
  });
  ipcMain.handle('desktop:badge', (e, count: unknown) => {
    const origin = fromServer(e);
    const w = origin ? windows.get(origin) : undefined;
    if (!w || typeof count !== 'number' || !Number.isFinite(count)) return;
    w.badge = Math.max(0, Math.min(9999, Math.floor(count)));
    updateBadge();
  });
  // A message for the person: the system's notification, shown by the app (the
  // page's own Notification does not reach Windows' notification centre from a
  // minimised window). A click shows its server and opens the place.
  ipcMain.handle('desktop:notify', (e, note: unknown) => {
    const origin = fromServer(e);
    if (!origin || !note || typeof note !== 'object' || !Notification.isSupported()) return;
    const { title, body, channelId } = note as Record<string, unknown>;
    if (typeof title !== 'string' || typeof body !== 'string') return;
    if (
      channelId !== undefined &&
      (typeof channelId !== 'string' || !/^[0-9a-f-]{36}$/.test(channelId))
    )
      return;
    // With several servers, the server says whose message it is.
    const prefix = config.servers.length > 1 ? `${new URL(origin).host}: ` : '';
    const n = new Notification({
      title: (prefix + title).slice(0, 120),
      body: body.slice(0, 400),
      icon: join(assets, 'icon.png'),
      silent: true,
    });
    n.on('click', () => {
      if (!entry(origin)) return;
      activate(origin);
      showMain();
      if (channelId)
        windows.get(origin)?.win.webContents.send('desktop:notification-click', channelId);
    });
    n.show();
  });
  ipcMain.handle('desktop:server', (e) => fromServer(e) ?? (fromLocal(e) ? config.active : null));
  // The page gives the colors of its bar; the window's buttons take them.
  ipcMain.handle('desktop:title-bar', (e, colors: unknown) => {
    const origin = fromServer(e);
    const w = origin ? windows.get(origin) : undefined;
    if (!w || !colors || typeof colors !== 'object') return;
    const { color, symbolColor } = colors as Record<string, unknown>;
    if (!isBarColor(color) || !isBarColor(symbolColor)) return;
    w.bar = { color, symbolColor };
    w.win.setTitleBarOverlay(w.bar);
  });
  ipcMain.handle('desktop:prefs', (e) =>
    fromServer(e)
      ? {
          closeToTray: config.closeToTray,
          sessionKept: canKeepSession(),
          tray: !!tray,
          updates: updatesOn(),
          serverLocked: serverLocked(),
          canAddServer: canAddServer(),
          servers: config.servers.length,
        }
      : null,
  );
  ipcMain.handle('desktop:set-close-to-tray', (e, on: unknown) => {
    if (!fromServer(e) || typeof on !== 'boolean') return;
    setConfig({ ...config, closeToTray: on });
  });
  ipcMain.handle('desktop:check-updates', async (e) => {
    if (fromServer(e)) await checkForUpdates(true);
  });
  ipcMain.handle('frame:texts', (e) => (fromLocal(e) ? t().frame : null));
  ipcMain.handle('frame:back', (e) => {
    const view = fromLocal(e) ? frameViews.get(e.sender.id) : undefined;
    if (view?.webContents.navigationHistory.canGoBack())
      view.webContents.navigationHistory.goBack();
  });
  ipcMain.handle('frame:reload', (e) => {
    if (fromLocal(e)) frameViews.get(e.sender.id)?.webContents.reload();
  });

  ipcMain.handle('pair:texts', (e) =>
    fromLocal(e) ? { ...t().pair, offline: t().offline } : null,
  );
  // Whether the pairing page can go back to a server (one is paired).
  ipcMain.handle('pair:state', (e) => (fromLocal(e) ? { canClose: !!config.active } : null));
  ipcMain.handle('pair:close', (e) => {
    if (fromLocal(e)) closePairing();
  });
  ipcMain.handle('pair:recent', (e) => (fromLocal(e) ? config.recent : []));
  ipcMain.handle('pair:forget', (e, origin: unknown) => {
    if (!fromLocal(e) || typeof origin !== 'string') return config.recent;
    setConfig({ ...config, recent: config.recent.filter((r) => r.origin !== origin) });
    return config.recent;
  });
  ipcMain.handle(
    'pair:connect',
    async (
      e,
      address: unknown,
    ): Promise<{ ok: true } | { confirm: string } | { error: PairError; version?: string }> => {
      if (!fromLocal(e) || typeof address !== 'string' || serverLocked())
        return { error: 'invalid' };
      const n = normalize(address);
      if ('error' in n) return n;
      // A server already paired: show it.
      if (entry(n.origin)) {
        activate(n.origin);
        return { ok: true };
      }
      if (!canAddServer()) return { error: 'tooMany' };
      const r = await check(n.origin);
      if ('error' in r) return r;
      // A new server with a privacy policy: the page shows it before going on.
      const privacy = privacyUrlOf(r.meta);
      if (privacy && !config.recent.some((x) => x.origin === n.origin)) {
        pending = { origin: n.origin, privacy };
        return { confirm: new URL(n.origin).host };
      }
      addServer(n.origin);
      return { ok: true };
    },
  );
  ipcMain.handle('pair:continue', (e) => {
    if (!fromLocal(e) || !pending || serverLocked() || !canAddServer()) return;
    const { origin } = pending;
    pending = null;
    addServer(origin);
  });
  ipcMain.handle('pair:back', (e) => {
    if (fromLocal(e)) pending = null;
  });
  // Only the policy of the server the page shows, in the browser.
  ipcMain.handle('pair:privacy', (e) => {
    if (fromLocal(e) && pending) void shell.openExternal(pending.privacy);
  });
  ipcMain.handle('offline:retry', (e) => {
    if (fromLocal(e) && config.active) retryOnline(config.active);
  });
}

/** Pairs with a new server and shows it. */
function addServer(origin: string) {
  setConfig(withServer(config, origin));
  activate(origin);
}

// --- tray and badge --------------------------------------------------------------

function createTray() {
  if (process.platform !== 'win32' && process.platform !== 'linux') return;
  tray = new Tray(nativeImage.createFromPath(join(assets, 'tray.png')));
  tray.setToolTip(t().appName);
  refreshTray();
  tray.on('click', showMain);
}

function refreshTray() {
  if (!tray || !config) return;
  const servers = config.servers.length > 1 || canAddServer() ? serverMenu() : [];
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: t().menu.show, click: showMain },
      ...(servers.length > 0 ? [{ type: 'separator' as const }, ...servers] : []),
      { type: 'separator' },
      { label: t().menu.quit, click: () => app.quit() },
    ]),
  );
}

const badgeIcon = () => nativeImage.createFromPath(join(assets, 'badge.png'));

/** The count of all servers together on the taskbar or dock and the tray. */
function updateBadge() {
  const count = Math.min(
    9999,
    [...windows.values()].reduce((sum, w) => sum + w.badge, 0),
  );
  app.setBadgeCount(count);
  // Windows has no count on the taskbar button: a dot over the icon says it.
  if (process.platform === 'win32')
    for (const w of windows.values())
      w.win.setOverlayIcon(count > 0 ? badgeIcon() : null, count > 0 ? String(count) : '');
  tray?.setToolTip(count > 0 ? `${t().appName} (${count})` : t().appName);
  refreshTray();
}

export const forTests = { normalize, fill };
