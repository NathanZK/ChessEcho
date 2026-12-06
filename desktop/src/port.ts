import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { type AddressInfo, createServer } from 'node:net';
import { dirname } from 'node:path';

export const DEFAULT_PORT = 47821;

/** Binds `port` on 127.0.0.1 (0 = any) and releases it; null when it is taken. */
function tryListen(port: number): Promise<number | null> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once('error', () => resolve(null));
    server.listen(port, '127.0.0.1', () => {
      const bound = (server.address() as AddressInfo).port;
      server.close(() => resolve(bound));
    });
  });
}

export async function freePort(): Promise<number> {
  const port = await tryListen(0);
  if (port === null) throw new Error('No free TCP port on 127.0.0.1.');
  return port;
}

function storedPort(configPath: string): number | undefined {
  try {
    const port: unknown = JSON.parse(readFileSync(configPath, 'utf8')).port;
    return typeof port === 'number' && Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The port stays the same across launches because the page's localStorage is scoped to its origin.
 * A stored port that is busy is left stored: this launch alone runs on a free one (the page starts without its
 * saved state once), instead of moving the origin for good.
 */
export async function choosePort(configPath: string, defaultPort = DEFAULT_PORT): Promise<number> {
  const stored = storedPort(configPath);
  const port = (await tryListen(stored ?? defaultPort)) ?? (await freePort());
  if (stored === undefined) {
    mkdirSync(dirname(configPath), { recursive: true });
    writeFileSync(configPath, `${JSON.stringify({ port }, null, 2)}\n`);
  }
  return port;
}
