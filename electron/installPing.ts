import { promises as fsp } from 'fs';
import { join } from 'path';
import { randomUUID } from 'crypto';

// Anonymous install counter: sends a random per-install id, the app version and an OS label.
// Nothing else is sent. Failures are swallowed; one retry only, no queue.

const ID_RE = /^[A-Za-z0-9-]{8,64}$/;

export interface InstallPingOptions {
  userDataDir: string;
  appVersion: string;
  url: string;
  fetchImpl: (url: string, init?: any) => Promise<{ ok: boolean }>;
  osText: string;
  retryDelayMs?: number;
  timeoutMs?: number;
  log?: (msg: string) => void;
}

export interface InstallPingResult {
  sent: boolean;
  attempts: number;
  reason?: string;
}

async function loadOrCreateId(dir: string): Promise<string | null> {
  const file = join(dir, 'install-id.json');
  try {
    const parsed = JSON.parse(await fsp.readFile(file, 'utf8'));
    if (parsed && typeof parsed.id === 'string' && ID_RE.test(parsed.id)) return parsed.id;
  } catch {
    // missing or unreadable: create a new one below
  }
  const id = randomUUID();
  try {
    await fsp.mkdir(dir, { recursive: true });
    await fsp.writeFile(file, JSON.stringify({ id }), 'utf8');
    return id;
  } catch {
    // An id that cannot be persisted would count as a new install on every launch.
    return null;
  }
}

async function postOnce(o: InstallPingOptions, body: string): Promise<boolean> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), o.timeoutMs ?? 8000);
  try {
    const res = await o.fetchImpl(o.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      signal: ctrl.signal,
    });
    return !!res && res.ok === true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export async function sendInstallPing(opts: InstallPingOptions): Promise<InstallPingResult> {
  const id = await loadOrCreateId(opts.userDataDir);
  if (!id) return { sent: false, attempts: 0, reason: 'id-not-saved' };
  const body = JSON.stringify({ id, version: opts.appVersion, os: opts.osText });
  if (await postOnce(opts, body)) return { sent: true, attempts: 1 };
  await new Promise((r) => setTimeout(r, opts.retryDelayMs ?? 60000));
  if (await postOnce(opts, body)) return { sent: true, attempts: 2 };
  opts.log?.('install ping failed');
  return { sent: false, attempts: 2, reason: 'failed' };
}
