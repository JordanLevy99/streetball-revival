import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  DiscordError,
  authorizeUrl,
  exchangeCode,
  fetchIdentity,
  redirectUri,
} from '../src/auth/discord.ts';
import {
  OAUTH_STATE_MAX_AGE_S,
  SESSION_MAX_AGE_S,
  createSession,
  endSession,
  newOAuthState,
  sameState,
  sessionAccount,
  upsertAccount,
} from '../src/auth/sessions.ts';
import { type Config, loadConfig } from '../src/config.ts';
import { openDb } from '../src/db/schema.ts';

const SECRET = 'test-client-secret';
const TOKEN = 'test-access-token';

const ENV = {
  PUBLIC_URL: 'https://example.test',
  DB_PATH: '/srv/site/site.db',
  RESULTS_DIR: '/srv/site/results',
  DISCORD_CLIENT_ID: 'test-client-id',
  DISCORD_CLIENT_SECRET: SECRET,
};

const DAY_MS = 24 * 60 * 60 * 1000;

function config(overrides: Record<string, string | undefined> = {}): Config {
  return loadConfig({ ...ENV, ...overrides });
}

type Call = { url: string; init: RequestInit | undefined };

/** A fake fetch that records each call and answers with `respond`'s Response. */
function fakeFetch(respond: () => Response): { fetchFn: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return respond();
  }) as typeof fetch;
  return { fetchFn, calls };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

const failingFetch = (async () => {
  throw new TypeError('fetch failed');
}) as typeof fetch;

/** Awaits `promise`, expecting it to reject with a DiscordError, and returns that error. */
async function discordError(promise: Promise<unknown>): Promise<DiscordError> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(DiscordError);
  return error as DiscordError;
}

describe('loadConfig', () => {
  it('reads_every_value_and_applies_defaults', () => {
    expect(loadConfig(ENV)).toEqual({
      basePath: '/streetball',
      publicUrl: 'https://example.test',
      port: 3020,
      dbPath: '/srv/site/site.db',
      resultsDir: '/srv/site/results',
      discordClientId: 'test-client-id',
      discordClientSecret: SECRET,
      secureCookies: true,
    });
  });

  it('reports_every_missing_variable_at_once', () => {
    expect(() => loadConfig({ DB_PATH: '/srv/site/site.db', DISCORD_CLIENT_SECRET: '' })).toThrow(
      /PUBLIC_URL, RESULTS_DIR, DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET/,
    );
  });

  it('normalizes_the_base_path_and_public_url', () => {
    expect(config({ BASE_PATH: 'games/streetball/' }).basePath).toBe('/games/streetball');
    expect(config({ BASE_PATH: '/' }).basePath).toBe('');
    expect(config({ PUBLIC_URL: 'https://example.test/' }).publicUrl).toBe('https://example.test');
  });

  it('rejects_a_public_url_that_is_not_an_absolute_http_url', () => {
    for (const url of ['jordanlevy.xyz', 'ftp://x']) {
      expect(() => config({ PUBLIC_URL: url }), url).toThrow(`PUBLIC_URL must be an absolute http(s) URL, got "${url}"`);
    }
    expect(config({ PUBLIC_URL: 'https://x/' }).publicUrl).toBe('https://x');
  });

  it('rejects_a_port_that_is_not_a_positive_integer', () => {
    for (const port of ['abc', '0', '-1', '30.5', '70000']) {
      expect(() => config({ PORT: port }), port).toThrow(/PORT/);
    }
    expect(config({ PORT: '8080' }).port).toBe(8080);
  });

  it('turns_secure_cookies_off_only_for_false_or_0', () => {
    expect(config({ SECURE_COOKIES: 'FALSE' }).secureCookies).toBe(false);
    expect(config({ SECURE_COOKIES: '0' }).secureCookies).toBe(false);
    expect(config({ SECURE_COOKIES: 'true' }).secureCookies).toBe(true);
    expect(config({ SECURE_COOKIES: 'no' }).secureCookies).toBe(true);
  });
});

describe('authorizeUrl', () => {
  it('asks_for_identify_with_exactly_the_expected_params', () => {
    const url = new URL(authorizeUrl(config(), 'state-123'));
    expect(url.origin + url.pathname).toBe('https://discord.com/oauth2/authorize');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: 'test-client-id',
      response_type: 'code',
      scope: 'identify',
      redirect_uri: 'https://example.test/streetball/auth/callback',
      state: 'state-123',
      prompt: 'none',
    });
  });

  it('builds_the_redirect_uri_under_the_base_path', () => {
    expect(redirectUri(config({ BASE_PATH: '/' }))).toBe('https://example.test/auth/callback');
  });
});

describe('exchangeCode', () => {
  it('posts_the_code_form_encoded_and_returns_the_access_token', async () => {
    const { fetchFn, calls } = fakeFetch(() => jsonResponse({ access_token: TOKEN, token_type: 'Bearer' }));

    expect(await exchangeCode(config(), 'code-abc', fetchFn)).toBe(TOKEN);

    expect(calls).toHaveLength(1);
    const [{ url, init }] = calls;
    expect(url).toBe('https://discord.com/api/oauth2/token');
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('Content-Type')).toBe('application/x-www-form-urlencoded');
    expect(Object.fromEntries(new URLSearchParams(String(init?.body)))).toEqual({
      client_id: 'test-client-id',
      client_secret: SECRET,
      grant_type: 'authorization_code',
      code: 'code-abc',
      redirect_uri: 'https://example.test/streetball/auth/callback',
    });
  });

  it('rejects_a_discord_4xx_with_its_status_and_without_the_secret', async () => {
    const { fetchFn } = fakeFetch(() => jsonResponse({ error: 'invalid_grant' }, 400));
    const error = await discordError(exchangeCode(config(), 'code-abc', fetchFn));
    expect(error.status).toBe(400);
    expect(error.kind).toBe('rejected');
    expect(error.message).not.toContain(SECRET);
  });

  it('rejects_a_network_failure_as_unreachable', async () => {
    const error = await discordError(exchangeCode(config(), 'code-abc', failingFetch));
    expect(error.kind).toBe('unreachable');
    expect(error.status).toBeUndefined();
  });

  it('rejects_a_reply_without_an_access_token_or_that_is_not_json', async () => {
    const missing = fakeFetch(() => jsonResponse({ token_type: 'Bearer' }));
    expect((await discordError(exchangeCode(config(), 'c', missing.fetchFn))).kind).toBe('malformed');

    const garbage = fakeFetch(() => new Response('<html>oops</html>', { status: 200 }));
    expect((await discordError(exchangeCode(config(), 'c', garbage.fetchFn))).kind).toBe('malformed');
  });
});

describe('fetchIdentity', () => {
  const ME = { id: '80351110224678912', username: 'harborjo', global_name: 'Harbor Jo', avatar: 'a1b2c3' };

  it('gets_the_user_with_the_bearer_token_and_prefers_the_global_name', async () => {
    const { fetchFn, calls } = fakeFetch(() => jsonResponse(ME));

    expect(await fetchIdentity(TOKEN, fetchFn)).toEqual({ id: ME.id, name: 'Harbor Jo', avatar: 'a1b2c3' });

    const [{ url, init }] = calls;
    expect(url).toBe('https://discord.com/api/users/@me');
    expect(init?.method ?? 'GET').toBe('GET');
    expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${TOKEN}`);
  });

  it('falls_back_to_the_username_and_a_null_avatar', async () => {
    const { fetchFn } = fakeFetch(() => jsonResponse({ ...ME, global_name: null, avatar: null }));
    expect(await fetchIdentity(TOKEN, fetchFn)).toEqual({ id: ME.id, name: 'harborjo', avatar: null });
  });

  it('rejects_a_401_without_the_token_in_the_message', async () => {
    const { fetchFn } = fakeFetch(() => jsonResponse({ message: '401: Unauthorized' }, 401));
    const error = await discordError(fetchIdentity(TOKEN, fetchFn));
    expect(error.status).toBe(401);
    expect(error.message).not.toContain(TOKEN);
  });

  it('rejects_a_network_failure_and_a_user_without_an_id', async () => {
    expect((await discordError(fetchIdentity(TOKEN, failingFetch))).kind).toBe('unreachable');
    const { fetchFn } = fakeFetch(() => jsonResponse({ username: 'harborjo' }));
    expect((await discordError(fetchIdentity(TOKEN, fetchFn))).kind).toBe('malformed');
  });
});

describe('sessions', () => {
  const JO = { id: '111', name: 'Harbor Jo', avatar: null };
  const START = new Date('2026-11-01T05:00:00Z');
  let db: DatabaseSync;

  beforeEach(() => {
    db = openDb(':memory:');
    upsertAccount(db, JO, START);
  });

  afterEach(() => {
    db.close();
  });

  it('creates_an_opaque_32_byte_id_that_maps_to_the_account', () => {
    const sid = createSession(db, JO.id, START);
    expect(sid).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(createSession(db, JO.id, START)).not.toBe(sid);
    expect(sessionAccount(db, sid, START)).toBe(JO.id);
  });

  it('expires_after_30_days_and_deletes_the_row', () => {
    const sid = createSession(db, JO.id, START);
    expect(SESSION_MAX_AGE_S).toBe(30 * 24 * 60 * 60);
    expect(sessionAccount(db, sid, new Date(START.getTime() + 30 * DAY_MS - 1000))).toBe(JO.id);
    expect(sessionAccount(db, sid, new Date(START.getTime() + 30 * DAY_MS))).toBeNull();
    expect(db.prepare('SELECT COUNT(*) AS n FROM sessions').get()?.n).toBe(0);
  });

  it('treats_an_unreadable_expiry_as_expired_and_deletes_the_row', () => {
    const sid = createSession(db, JO.id, START);
    db.prepare('UPDATE sessions SET expires_at = ? WHERE id = ?').run('garbage', sid);
    expect(sessionAccount(db, sid, START)).toBeNull();
    expect(db.prepare('SELECT COUNT(*) AS n FROM sessions').get()?.n).toBe(0);
  });

  it('returns_null_for_an_unknown_id_and_after_ending', () => {
    const sid = createSession(db, JO.id, START);
    expect(sessionAccount(db, 'not-a-session', START)).toBeNull();
    endSession(db, sid);
    expect(sessionAccount(db, sid, START)).toBeNull();
  });
});

describe('upsertAccount', () => {
  it('updates_name_avatar_and_last_seen_on_a_second_sign_in_keeping_created_at', () => {
    const db = openDb(':memory:');
    upsertAccount(db, { id: '111', name: 'Harbor Jo', avatar: null }, new Date('2026-11-01T05:00:00Z'));
    upsertAccount(db, { id: '111', name: 'Lot 9 Jo', avatar: 'f00d' }, new Date('2026-11-02T06:00:00Z'));

    expect(db.prepare('SELECT * FROM accounts').all()).toEqual([
      {
        discord_id: '111',
        display_name: 'Lot 9 Jo',
        avatar: 'f00d',
        created_at: '2026-11-01T05:00:00Z',
        last_seen_at: '2026-11-02T06:00:00Z',
      },
    ]);
    db.close();
  });
});

describe('oauth state', () => {
  it('is_16_random_bytes_and_lives_10_minutes', () => {
    const state = newOAuthState();
    expect(state).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(newOAuthState()).not.toBe(state);
    expect(OAUTH_STATE_MAX_AGE_S).toBe(600);
  });

  it('compares_equal_values_and_refuses_missing_or_different_ones', () => {
    const state = newOAuthState();
    expect(sameState(state, `${state}`)).toBe(true);
    expect(sameState(state, newOAuthState())).toBe(false);
    expect(sameState(state, state.slice(1))).toBe(false);
    expect(sameState(state, undefined)).toBe(false);
    expect(sameState(undefined, undefined)).toBe(false);
    expect(sameState('', '')).toBe(false);
  });
});
