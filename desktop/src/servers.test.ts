// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import {
  MAX_SERVERS,
  linkServer,
  readConfig,
  serverKey,
  withServer,
  withoutServer,
} from './servers';

const A = 'https://chat.a.example';
const B = 'https://chat.b.example';

describe('servers', () => {
  it('keeps the server of an older app where its data is', () => {
    const c = readConfig({
      server: A,
      idp: 'https://id.a.example',
      recent: [],
      closeToTray: false,
    });
    expect(c.active).toBe(A);
    expect(c.closeToTray).toBe(false);
    expect(c.servers).toEqual([
      {
        origin: A,
        idp: 'https://id.a.example',
        partition: 'persist:cenacle',
        idPartition: 'persist:cenacle-id',
        tokenFile: 'session.bin',
      },
    ]);
    expect(readConfig(JSON.parse(JSON.stringify(c)))).toEqual(c);
  });

  it('gives each new server its own partitions and token file', () => {
    const c = withServer(withServer(readConfig(null), A), B);
    expect(c.active).toBe(B);
    const [a, b] = c.servers;
    expect(a!.partition).toBe(`persist:cenacle-${serverKey(A)}`);
    expect(b!.tokenFile).toBe(`sessions/${serverKey(B)}.bin`);
    expect(new Set(c.servers.flatMap((s) => [s.partition, s.idPartition, s.tokenFile])).size).toBe(
      6,
    );
    // Adding again only shows it.
    expect(withServer(c, A).servers).toHaveLength(2);
    expect(withServer(c, A).active).toBe(A);
  });

  it('never takes partitions, files or odd origins from the stored file', () => {
    const c = readConfig({
      servers: [
        {
          origin: A,
          partition: 'persist:cenacle-id',
          tokenFile: '../../etc/passwd',
          idp: 'javascript:x',
        },
        { origin: 'https://x.example/path' },
        { origin: A },
      ],
      active: 'https://elsewhere.example',
    });
    expect(c.servers).toHaveLength(1);
    expect(c.servers[0]!.tokenFile).toBe(`sessions/${serverKey(A)}.bin`);
    expect(c.servers[0]!.idp).toBeNull();
    expect(c.active).toBe(A);
    const many = readConfig({
      servers: Array.from({ length: 20 }, (_, i) => ({ origin: `https://s${i}.example` })),
    });
    expect(many.servers).toHaveLength(MAX_SERVERS);
  });

  it('shows the next server when the shown one goes', () => {
    const c = withServer(withServer(readConfig(null), A), B);
    expect(withoutServer(c, B).active).toBe(A);
    expect(withoutServer(c, A).active).toBe(B);
    expect(withoutServer(withoutServer(c, A), B).active).toBeNull();
  });

  it('opens a link at the server it names, else the shown one', () => {
    const c = withServer(withServer(readConfig(null), A), B);
    expect(linkServer('cenacle://open/c/1?server=chat.a.example', c.servers, c.active)).toEqual({
      origin: A,
      link: 'cenacle://open/c/1',
    });
    expect(linkServer('cenacle://open/c/1', c.servers, c.active)?.origin).toBe(B);
    expect(linkServer('cenacle://open/c/1?server=evil.example', c.servers, c.active)).toBeNull();
  });
});
