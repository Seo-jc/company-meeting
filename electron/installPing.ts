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
  fetchImpl: (url: string, init?: any) => Promise<{ ok: boolean; json?: () => Promise<any> }>;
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

type IdRead = { kind: 'ok'; id: string } | { kind: 'missing' } | { kind: 'invalid' } | { kind: 'error' };

async function readId(file: string): Promise<IdRead> {
  let text: string;
  try {
    text = await fsp.readFile(file, 'utf8');
  } catch (e: any) {
    return e && e.code === 'ENOENT' ? { kind: 'missing' } : { kind: 'error' };
  }
  try {
    const parsed = JSON.parse(text.replace(/^﻿/, '')); // tolerate a BOM added by a text editor
    if (parsed && typeof parsed.id === 'string' && ID_RE.test(parsed.id)) {
      return { kind: 'ok', id: parsed.id };
    }
  } catch {
    // fall through
  }
  return { kind: 'invalid' };
}

// Returns an id only when it is safely persisted; otherwise null (nothing is sent).
async function loadOrCreateId(
  dir: string,
): Promise<{ id: string | null; reason?: string }> {
  const file = join(dir, 'install-id.json');
  const first = await readId(file);
  if (first.kind === 'ok') return { id: first.id };
  if (first.kind === 'error') return { id: null, reason: 'id-unreadable' };

  const id = randomUUID();
  const content = JSON.stringify({ id });

  if (first.kind === 'missing') {
    try {
      await fsp.mkdir(dir, { recursive: true });
      await fsp.writeFile(file, content, { encoding: 'utf8', flag: 'wx' });
      return { id };
    } catch (e: any) {
      if (e && e.code === 'EEXIST') {
        const again = await readId(file);
        if (again.kind === 'ok') return { id: again.id };
      }
      return { id: null, reason: 'id-not-saved' };
    }
  }

  // Existing but malformed file: replace atomically via a temp file in the same folder.
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    await fsp.writeFile(tmp, content, 'utf8');
    await fsp.rename(tmp, file);
    // Use whatever id the file holds now, so two processes repairing it at once settle on one id.
    const after = await readId(file);
    return after.kind === 'ok' ? { id: after.id } : { id: null, reason: 'id-not-saved' };
  } catch {
    try {
      await fsp.unlink(tmp);
    } catch {
      // ignore
    }
    return { id: null, reason: 'id-not-saved' };
  }
}

async function postOnce(o: InstallPingOptions, body: string): Promise<'ok' | 'dropped' | 'fail'> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), o.timeoutMs ?? 8000);
  try {
    const res = await o.fetchImpl(o.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      signal: ctrl.signal,
    });
    if (!res || res.ok !== true) return 'fail';
    if (typeof res.json === 'function') {
      try {
        const data = await res.json();
        if (data && data.dropped === true) return 'dropped';
      } catch {
        // unreadable body: rely on ok alone
      }
    }
    return 'ok';
  } catch {
    return 'fail';
  } finally {
    clearTimeout(timer);
  }
}

export async function sendInstallPing(opts: InstallPingOptions): Promise<InstallPingResult> {
  const got = await loadOrCreateId(opts.userDataDir);
  if (!got.id) return { sent: false, attempts: 0, reason: got.reason ?? 'id-not-saved' };
  const body = JSON.stringify({ id: got.id, version: opts.appVersion, os: opts.osText });
  const r1 = await postOnce(opts, body);
  if (r1 === 'ok') return { sent: true, attempts: 1 };
  const delay = opts.retryDelayMs ?? 60000 + Math.floor(Math.random() * 60000);
  await new Promise((r) => setTimeout(r, delay));
  const r2 = await postOnce(opts, body);
  if (r2 === 'ok') return { sent: true, attempts: 2 };
  opts.log?.('install ping failed');
  return { sent: false, attempts: 2, reason: r1 === 'dropped' && r2 === 'dropped' ? 'dropped' : 'failed' };
}
