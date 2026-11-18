// SPDX-License-Identifier: AGPL-3.0-only
import { app, safeStorage } from 'electron';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { readConfig, type Config, type ServerEntry } from './servers.js';

export type { Config, ServerEntry } from './servers.js';
export { remember } from './servers.js';

const file = (name: string) => join(app.getPath('userData'), name);

function writeFile(name: string, data: string | Buffer) {
  const path = file(name);
  mkdirSync(dirname(path), { recursive: true });
  // Owner only: the session files are encrypted, but still nobody else's business.
  writeFileSync(path, data, { mode: 0o600 });
}

export function loadConfig(): Config {
  try {
    return readConfig(JSON.parse(readFileSync(file('config.json'), 'utf8')));
  } catch {
    return readConfig(null);
  }
}

export function saveConfig(config: Config): void {
  writeFile('config.json', JSON.stringify(config, null, 2));
}

/**
 * Whether sessions can be kept on disk: only when the operating system
 * encrypts them (DPAPI on Windows, the keyring on Linux). Without a keyring
 * Electron falls back to a fixed key; then a session lasts until the app
 * quits instead of being written in a form anyone could read.
 */
export function canKeepSession(): boolean {
  if (!safeStorage.isEncryptionAvailable()) return false;
  if (process.platform === 'linux') {
    const backend = safeStorage.getSelectedStorageBackend();
    return backend !== 'basic_text' && backend !== 'unknown';
  }
  return true;
}

/** Session tokens in memory, by server. */
const tokens = new Map<string, string>();

/** The session token of a server, or null when signed out there. */
export function loadToken(server: ServerEntry): string | null {
  const known = tokens.get(server.origin);
  if (known) return known;
  if (!canKeepSession()) return null;
  try {
    const token = safeStorage.decryptString(readFileSync(file(server.tokenFile)));
    tokens.set(server.origin, token);
    return token;
  } catch {
    return null;
  }
}

export function saveToken(server: ServerEntry, token: string): void {
  tokens.set(server.origin, token);
  if (canKeepSession()) writeFile(server.tokenFile, safeStorage.encryptString(token));
}

export function clearToken(server: ServerEntry): void {
  tokens.delete(server.origin);
  rmSync(file(server.tokenFile), { force: true });
}
