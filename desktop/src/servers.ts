// SPDX-License-Identifier: AGPL-3.0-only
// The servers the app is paired with (ADR 0062): each keeps its own pages'
// data, its own Cenacle ID pages and its own session token.
import { createHash } from 'node:crypto';

/** How many servers the app keeps at once. */
export const MAX_SERVERS = 10;

export interface ServerEntry {
  /** The server's origin. */
  origin: string;
  /** The origin of its Cenacle ID, learnt during sign-in (its pages open in the app). */
  idp: string | null;
  /** The persistent session of its pages (storage, drafts, cache). */
  partition: string;
  /** The persistent session of its Cenacle ID's pages. */
  idPartition: string;
  /** The file of its session token (encrypted), in the app's data folder. */
  tokenFile: string;
}

/** What the app remembers between starts (no secrets). */
export interface Config {
  /** The paired servers, in the order they were added. */
  servers: ServerEntry[];
  /** The server shown, or null when none is (pairing). */
  active: string | null;
  /** Servers used before, newest first. */
  recent: { origin: string; usedAt: string }[];
  bounds?: { x: number; y: number; width: number; height: number; maximized: boolean };
  /** Closing the window keeps the app in the tray. */
  closeToTray: boolean;
}

export const DEFAULTS: Config = { servers: [], active: null, recent: [], closeToTray: true };

/** A short, stable name of a server for its files and partitions. */
export const serverKey = (origin: string) =>
  createHash('sha256').update(origin).digest('hex').slice(0, 16);

/** A server added now. */
export function newEntry(origin: string): ServerEntry {
  const key = serverKey(origin);
  return {
    origin,
    idp: null,
    partition: `persist:cenacle-${key}`,
    idPartition: `persist:cenacle-id-${key}`,
    tokenFile: `sessions/${key}.bin`,
  };
}

/**
 * The server of the app before it kept several (up to 0.99.5): its data stays
 * where it was, so nothing is signed out or lost by the update.
 */
export function legacyEntry(origin: string, idp: string | null): ServerEntry {
  return {
    origin,
    idp,
    partition: 'persist:cenacle',
    idPartition: 'persist:cenacle-id',
    tokenFile: 'session.bin',
  };
}

const isOrigin = (v: unknown): v is string => {
  if (typeof v !== 'string') return false;
  try {
    const u = new URL(v);
    return (u.protocol === 'https:' || u.protocol === 'http:') && u.origin === v;
  } catch {
    return false;
  }
};

/** Reads a stored configuration of any version; what it cannot use is dropped. */
export function readConfig(raw: unknown): Config {
  if (!raw || typeof raw !== 'object') return { ...DEFAULTS, servers: [], recent: [] };
  const o = raw as Record<string, unknown>;
  const config: Config = {
    ...DEFAULTS,
    servers: [],
    recent: Array.isArray(o.recent)
      ? (o.recent as Config['recent']).filter((r) => isOrigin(r?.origin)).slice(0, 5)
      : [],
    closeToTray: typeof o.closeToTray === 'boolean' ? o.closeToTray : true,
  };
  if (o.bounds && typeof o.bounds === 'object') config.bounds = o.bounds as Config['bounds'];
  if (Array.isArray(o.servers)) {
    for (const s of o.servers as Partial<ServerEntry>[]) {
      if (!s || !isOrigin(s.origin) || config.servers.some((x) => x.origin === s.origin)) continue;
      // Partitions and files are the app's own names: never taken from the file as they are.
      const legacy = s.partition === 'persist:cenacle';
      const entry = legacy ? legacyEntry(s.origin, null) : newEntry(s.origin);
      entry.idp = isOrigin(s.idp) ? s.idp : null;
      config.servers.push(entry);
      if (config.servers.length === MAX_SERVERS) break;
    }
  } else if (isOrigin(o.server)) {
    // Before 1.0: one paired server.
    config.servers = [legacyEntry(o.server, isOrigin(o.idp) ? o.idp : null)];
  }
  const active = o.active ?? o.server;
  config.active = config.servers.some((s) => s.origin === active)
    ? (active as string)
    : (config.servers[0]?.origin ?? null);
  return config;
}

/** The configuration with a server added (or kept) and shown. */
export function withServer(config: Config, origin: string): Config {
  const servers = config.servers.some((s) => s.origin === origin)
    ? config.servers
    : [...config.servers, newEntry(origin)];
  return { ...config, servers, active: origin };
}

/** The configuration without a server; the next one is shown, if any. */
export function withoutServer(config: Config, origin: string): Config {
  const servers = config.servers.filter((s) => s.origin !== origin);
  const active = config.active === origin ? (servers[0]?.origin ?? null) : config.active;
  return { ...config, servers, active };
}

/** Records a server as used now, keeping the five most recent. */
export function remember(config: Config, origin: string): Config {
  const recent = [
    { origin, usedAt: new Date().toISOString() },
    ...config.recent.filter((r) => r.origin !== origin),
  ].slice(0, 5);
  return { ...config, recent };
}

/**
 * Which server a cenacle:// link is for: the one its `server` parameter names
 * by host, else the one shown. The parameter is taken out of the link.
 */
export function linkServer(
  link: string,
  servers: readonly ServerEntry[],
  active: string | null,
): { origin: string; link: string } | null {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return null;
  }
  const host = url.searchParams.get('server');
  url.searchParams.delete('server');
  const origin = host ? servers.find((s) => new URL(s.origin).host === host)?.origin : active;
  return origin ? { origin, link: url.toString() } : null;
}
