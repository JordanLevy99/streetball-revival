import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createApp } from '../src/app.ts';
import { createSession, sessionAccount, upsertAccount } from '../src/auth/sessions.ts';
import { claimsOf } from '../src/claims.ts';
import { type Config, loadConfig } from '../src/config.ts';
import { importResultFile } from '../src/db/importer.ts';
import { openDb } from '../src/db/schema.ts';

const FIXTURES = join(import.meta.dirname, 'fixtures');
const GAME_A = join(FIXTURES, 'game-a.json');
const GAME_B = join(FIXTURES, 'game-b.json');
const GAME_A_ID = '20261101T030405Z-park-r0';
const GAME_B_ID = '20261101T034210Z-park-r1';

const BASE = '/streetball';
const PUBLIC_URL = 'https://example.test';
const NOW = new Date('2026-11-02T00:00:00Z');
const RELEASES = 'https://github.com/JordanLevy99/streetball-revival/releases/latest';
const MACOS_TEXT =
  'macOS blocks apps from unidentified developers the first time. Right-click Streetball Revival and choose Open, ' +
  'then Open again. (Or: System Settings → Privacy & Security → Open Anyway.)';

const ENV = {
  PUBLIC_URL,
  DB_PATH: ':memory:',
  RESULTS_DIR: '/srv/site/results',
  DISCORD_CLIENT_ID: 'test-client-id',
  DISCORD_CLIENT_SECRET: 'test-client-secret',
};

const DISCORD_USER = { id: '80351110224678912', username: 'harborjo', global_name: 'Harbor Jo', avatar: 'a_8342729096ea3675442027381ff50dfe' };

function config(overrides: Record<string, string> = {}): Config {
  return loadConfig({ ...ENV, ...overrides });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

/** A Discord that answers the token exchange and the user lookup. */
const discordFetch = (async (input: string | URL | Request) => {
  const url = String(input);
  if (url.endsWith('/oauth2/token')) return jsonResponse({ access_token: 'test-access-token', token_type: 'Bearer' });
  if (url.endsWith('/users/@me')) return jsonResponse(DISCORD_USER);
  return jsonResponse({ message: 'unexpected' }, 404);
}) as typeof fetch;

const unreachableFetch = (async () => {
  throw new TypeError('fetch failed');
}) as typeof fetch;

const rejectingFetch = (async () => jsonResponse({ error: 'invalid_grant' }, 400)) as typeof fetch;

let db: DatabaseSync;
let dir: string;
let cfg: Config;
let fetchFn: typeof fetch;

beforeEach(() => {
  db = openDb(':memory:');
  dir = mkdtempSync(join(tmpdir(), 'streetball-app-'));
  expect(importResultFile(db, GAME_A)).toBe('imported');
  expect(importResultFile(db, GAME_B)).toBe('imported');
  cfg = config();
  fetchFn = discordFetch;
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

function app() {
  return createApp({ db, config: cfg, fetch: fetchFn, now: () => NOW });
}

type Send = { sid?: string; cookie?: string; origin?: string };

function get(path: string, send: Send = {}): Promise<Response> {
  return Promise.resolve(app().request(path, { headers: _headers(send) }));
}

function post(path: string, form: Record<string, string>, send: Send = {}): Promise<Response> {
  const headers = _headers(send);
  headers.set('Content-Type', 'application/x-www-form-urlencoded');
  return Promise.resolve(app().request(path, { method: 'POST', headers, body: new URLSearchParams(form).toString() }));
}

function _headers(send: Send): Headers {
  const headers = new Headers();
  const cookies = [send.sid === undefined ? '' : `sid=${send.sid}`, send.cookie ?? ''].filter(Boolean);
  if (cookies.length > 0) headers.set('Cookie', cookies.join('; '));
  if (send.origin !== undefined) headers.set('Origin', send.origin);
  return headers;
}

/** Signs in a Discord account directly and returns its session id. */
function signIn(id = DISCORD_USER.id, name = 'Harbor Jo', avatar: string | null = DISCORD_USER.avatar): string {
  upsertAccount(db, { id, name, avatar }, NOW);
  return createSession(db, id, NOW);
}

/** A page's markup with tags dropped and the entities `html` writes decoded: roughly what a reader sees. */
function text(body: string): string {
  return body
    .replace(/<[^>]*>/g, '')
    .replace(/\s+/g, ' ')
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

/** Every href and form action in a page. */
function links(body: string): string[] {
  return [...body.matchAll(/\b(?:href|action)="([^"]*)"/g)].map((m) => m[1]!);
}

function cookie(res: Response, name: string): string | undefined {
  return res.headers.getSetCookie().find((c) => c.startsWith(`${name}=`));
}

/** Imports a copy of game-a under a new id with `edit` applied. */
function importVariant(edit: (file: Record<string, unknown>) => void): void {
  const file = JSON.parse(readFileSync(GAME_A, 'utf8')) as Record<string, unknown>;
  file.id = '20261101T050000Z-park-r3';
  file.played_at = '2026-11-01T05:00:00Z';
  edit(file);
  const path = join(dir, 'variant.json');
  writeFileSync(path, JSON.stringify(file));
  expect(importResultFile(db, path)).toBe('imported');
}

function playerPath(key: string): string {
  return `${BASE}/players/${encodeURIComponent(key)}`;
}

describe('pages', () => {
  it('home_lists_standings_with_links_and_recent_games', async () => {
    const res = await get(`${BASE}/`);
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain('>Jo<');
    expect(body).toContain(`href="${playerPath('name:jo')}"`);
    expect(body).toContain('id="recent"');
    expect(body).toContain(`href="${BASE}/games/${GAME_A_ID}"`);
    expect(body).toContain('2026-11-01 03:04 UTC');
  });

  it('an_empty_site_says_no_games_yet_once_and_has_no_recent_section', async () => {
    db.close();
    db = openDb(':memory:');
    const res = await get(`${BASE}/`);
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(text(body).match(/No games yet/g)).toHaveLength(1);
    expect(body).toContain(`href="${BASE}/play"`);
    expect(body).not.toContain('id="recent"');
    expect(body).not.toContain('Recent games');
  });

  it('the_bare_base_path_also_serves_home', async () => {
    expect((await get(BASE)).status).toBe(200);
  });

  it('player_page_shows_record_averages_and_game_log', async () => {
    const res = await get(`${BASE}/players/name:jo`);
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain('<h1');
    expect(body).toContain('Jo');
    expect(body).toContain('Points');
    expect(body).toContain('Gamebreakers');
    expect(body).toContain(`href="${BASE}/games/${GAME_A_ID}"`);
    expect(body).toContain(`href="${BASE}/games/${GAME_B_ID}"`);
  });

  it('game_page_shows_both_box_scores_and_all_stats_behind_more', async () => {
    const res = await get(`${BASE}/games/${GAME_A_ID}`);
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain('Harbor Hawks');
    expect(body).toContain('Lot 9');
    expect(body).toContain('Ada Reyes');
    expect(body).toContain('Computer');
    expect(body).toMatch(/<details[^>]*>\s*<summary>More stats<\/summary>/);
    expect(body).toContain('Alley-oops');
    expect(body).toContain(`href="${playerPath('name:lee')}"`);
  });

  it('head_to_head_offers_every_player_and_shows_the_meeting', async () => {
    const res = await get(`${BASE}/h2h?a=name%3Ajo&b=name%3Alee`);
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain(`action="${BASE}/h2h"`);
    expect(body).toContain('<select name="a"');
    expect(body).toContain('<select name="b"');
    expect(body).toContain('value="name:max"');
    expect(body).toContain('<option value="name:jo" selected>');
    expect(body).toContain('<option value="name:lee" selected>');
    expect(body).toContain(`href="${BASE}/games/${GAME_A_ID}"`);
    expect(body).toContain(`href="${BASE}/games/${GAME_B_ID}"`);
  });

  it('head_to_head_labels_each_total_as_wins', async () => {
    importVariant(() => {});
    const body = await (await get(`${BASE}/h2h?a=name%3Ajo&b=name%3Alee`)).text();
    expect(body).toContain('<li><b>2 wins</b><span>Jo</span></li>');
    expect(body).toContain('<li><b>1 win</b><span>Lee</span></li>');
  });

  it('head_to_head_without_a_choice_shows_just_the_form', async () => {
    const res = await get(`${BASE}/h2h`);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('<select name="a"');
  });

  it('play_page_has_the_releases_link_steps_macos_text_and_host_note', async () => {
    const res = await get(`${BASE}/play`);
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain(`href="${RELEASES}"`);
    const words = text(body);
    expect(words).toContain('Windows, Linux and macOS (Apple Silicon)');
    expect(words).toContain(MACOS_TEXT);
    expect(words).toContain("Play on Jordan's server");
    expect(words).toMatch(/pick your own disc/i);
    expect(words).toContain("aren't recorded");
  });

  it('unknown_player_game_and_path_render_a_404_page', async () => {
    for (const path of [`${BASE}/players/name:nobody`, `${BASE}/games/nope`, `${BASE}/nowhere`]) {
      const res = await get(path);
      expect(res.status, path).toBe(404);
      const body = await res.text();
      expect(body, path).toContain(`href="${BASE}/play"`);
      expect(body, path).toContain('<h1');
    }
  });

  it('nav_says_sign_in_when_signed_out_and_your_name_when_signed_in', async () => {
    expect(await (await get(`${BASE}/`)).text()).toContain(`href="${BASE}/auth/login"`);
    const body = await (await get(`${BASE}/`, { sid: signIn() })).text();
    expect(body).toContain('Harbor Jo');
    expect(body).toContain(`href="${BASE}/me"`);
    expect(body).toContain(`https://cdn.discordapp.com/avatars/${DISCORD_USER.id}/${DISCORD_USER.avatar}.webp?size=64`);
  });

  it('an_avatar_hash_that_is_not_hex_is_never_put_in_a_url', async () => {
    const body = await (await get(`${BASE}/`, { sid: signIn(DISCORD_USER.id, 'Harbor Jo', '"><script>x</script>') })).text();
    expect(body).toContain('Harbor Jo');
    expect(body).not.toContain('cdn.discordapp.com');
    expect(body).not.toContain('<script>');
  });
});

describe('blank names', () => {
  const BLANK = playerPath('name:');

  beforeEach(() => {
    importVariant((file) => {
      (file.people as { name: string }[])[0]!.name = '';
    });
  });

  it('a_blank_name_shows_as_no_name_and_never_as_an_empty_link', async () => {
    const pages = [`${BASE}/`, BLANK, `${BASE}/games/20261101T050000Z-park-r3`, `${BASE}/h2h?a=name%3A&b=name%3Alee`];
    for (const path of pages) {
      const res = await get(path);
      expect(res.status, path).toBe(200);
      const body = await res.text();
      expect(body, path).toContain('(no name)');
      expect(body, path).not.toMatch(/<a [^>]*><\/a>/);
    }
  });

  it('the_player_page_titles_a_blank_name_as_no_name', async () => {
    const body = await (await get(BLANK)).text();
    expect(body).toContain('<title>(no name) · Streetball</title>');
    expect(body).toMatch(/<h1>\(no name\)<\/h1>/);
    expect(text(body)).toContain('Compare (no name) with someone');
  });

  it('head_to_head_offers_and_totals_a_blank_name_as_no_name', async () => {
    const body = await (await get(`${BASE}/h2h?a=name%3A&b=name%3Alee`)).text();
    expect(body).toContain('<option value="name:" selected>(no name)</option>');
    expect(body).toContain('<span>(no name)</span>');
  });
});

describe('base path', () => {
  it('every_link_and_form_stays_under_the_base_path', async () => {
    const sid = signIn();
    const paths = [`${BASE}/`, `${BASE}/players/name:jo`, `${BASE}/games/${GAME_A_ID}`, `${BASE}/play`, `${BASE}/me`,
      `${BASE}/h2h?a=name:jo&b=name:lee`, `${BASE}/games/nope`, `${BASE}/auth/callback?error=access_denied`];
    for (const path of paths) {
      const body = await (await get(path, { sid })).text();
      const found = links(body);
      expect(found.length, path).toBeGreaterThan(0);
      for (const link of found) expect(link.startsWith(`${BASE}/`) || link.startsWith('https://'), `${path}: ${link}`).toBe(true);
    }
  });

  it('every_redirect_stays_under_the_base_path', async () => {
    const sid = signIn();
    const responses = [
      await get(`${BASE}/auth/login`),
      await get(`${BASE}/me`),
      await post(`${BASE}/me/claims`, { name: 'jo' }),
      await post(`${BASE}/me/claims`, { name: 'jo' }, { sid }),
      await post(`${BASE}/me/claims/release`, { name: 'jo' }, { sid }),
      await post(`${BASE}/games/${GAME_A_ID}/claim`, { slot: '0' }, { sid }),
      await post(`${BASE}/auth/logout`, {}, { sid }),
    ];
    for (const res of responses) {
      const location = res.headers.get('Location') ?? '';
      expect(res.status, location).toBeGreaterThanOrEqual(300);
      expect(location.startsWith(`${BASE}/`) || location.startsWith('https://'), location).toBe(true);
    }
  });

  it('at_the_root_links_start_with_a_slash_and_cookies_use_path_slash', async () => {
    cfg = config({ BASE_PATH: '/' });
    const res = await get('/');
    expect(res.status).toBe(200);
    for (const link of links(await res.text())) expect(link.startsWith('/') || link.startsWith('https://'), link).toBe(true);
    expect(cookie(await get('/auth/login'), 'oauth_state')).toContain('Path=/;');
  });
});

describe('escaping', () => {
  beforeEach(() => {
    importVariant((file) => {
      const people = file.people as { name: string }[];
      people[0]!.name = '<b>x</b>';
      people[2]!.name = 'a"b';
      (file.teams as { name: string }[])[0]!.name = '<i>Hawks</i>';
      (file.characters as { name: string }[])[0]!.name = '<u>Ada</u>';
    });
  });

  it('names_from_result_files_render_as_text', async () => {
    const pages = [`${BASE}/`, `${BASE}/games/20261101T050000Z-park-r3`, playerPath('name:<b>x</b>')];
    for (const path of pages) {
      const res = await get(path, { sid: signIn() });
      expect(res.status, path).toBe(200);
      const body = await res.text();
      for (const tag of ['<b>x</b>', '<i>Hawks</i>', '<u>Ada</u>']) expect(body, path).not.toContain(tag);
    }
    const game = await (await get(`${BASE}/games/20261101T050000Z-park-r3`)).text();
    expect(game).toContain('&lt;b&gt;x&lt;/b&gt;');
    expect(game).toContain('&lt;i&gt;Hawks&lt;/i&gt;');
    expect(game).toContain('&lt;u&gt;Ada&lt;/u&gt;');
  });

  it('a_quote_in_a_name_is_escaped_inside_attributes', async () => {
    const body = await (await get(`${BASE}/h2h`)).text();
    expect(body).toContain('value="name:a&quot;b"');
    const home = await (await get(`${BASE}/`)).text();
    expect(home).toContain(`href="${playerPath('name:a"b')}"`);
    expect(home).toContain('>a&quot;b<');
  });

  it('a_message_code_in_the_query_is_never_echoed', async () => {
    const res = await get(`${BASE}/me?claim=%3Cscript%3E`, { sid: signIn() });
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain('Harbor Jo');
    expect(body).not.toContain('<script>');
    expect(body).not.toContain('&lt;script&gt;');
  });
});

describe('sign-in', () => {
  it('login_sets_a_short_lived_state_cookie_and_redirects_to_discord', async () => {
    const res = await get(`${BASE}/auth/login`);
    expect(res.status).toBe(302);
    const location = new URL(res.headers.get('Location')!);
    expect(location.origin + location.pathname).toBe('https://discord.com/oauth2/authorize');
    const state = location.searchParams.get('state')!;
    const set = cookie(res, 'oauth_state')!;
    expect(set).toContain(`oauth_state=${state};`);
    for (const attr of ['Max-Age=600', 'Path=/streetball', 'HttpOnly', 'Secure', 'SameSite=Lax']) expect(set).toContain(attr);
  });

  it('login_omits_secure_when_secure_cookies_is_off', async () => {
    cfg = config({ SECURE_COOKIES: 'false' });
    expect(cookie(await get(`${BASE}/auth/login`), 'oauth_state')).not.toContain('Secure');
  });

  it('callback_with_the_wrong_state_is_a_400_page_and_no_session', async () => {
    const res = await get(`${BASE}/auth/callback?code=x&state=wrong-state-value`, { cookie: 'oauth_state=right' });
    expect(res.status).toBe(400);
    const body = await res.text();
    expect(body).not.toContain('wrong-state-value');
    expect(cookie(res, 'sid')).toBeUndefined();
    expect(cookie(res, 'oauth_state')).toContain('Max-Age=0');
  });

  it('callback_without_a_state_cookie_or_code_is_a_400_page', async () => {
    expect((await get(`${BASE}/auth/callback?code=x&state=s`)).status).toBe(400);
    expect((await get(`${BASE}/auth/callback?state=s`, { cookie: 'oauth_state=s' })).status).toBe(400);
  });

  it('callback_after_the_user_cancels_says_so', async () => {
    const res = await get(`${BASE}/auth/callback?error=access_denied&state=s`, { cookie: 'oauth_state=s' });
    expect(res.status).toBe(400);
    expect(await res.text()).toContain('Sign-in was cancelled');
    expect(cookie(res, 'sid')).toBeUndefined();
  });

  it('callback_with_the_right_state_signs_in_and_goes_to_me', async () => {
    const res = await get(`${BASE}/auth/callback?code=x&state=s`, { cookie: 'oauth_state=s' });
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe(`${BASE}/me`);
    const set = cookie(res, 'sid')!;
    for (const attr of [`Max-Age=${30 * 24 * 60 * 60}`, 'Path=/streetball', 'HttpOnly', 'Secure', 'SameSite=Lax']) expect(set).toContain(attr);
    const sid = /^sid=([^;]+)/.exec(set)![1]!;
    expect(sessionAccount(db, sid, NOW)).toBe(DISCORD_USER.id);
    expect(cookie(res, 'oauth_state')).toContain('Max-Age=0');
    expect(await (await get(`${BASE}/me`, { sid })).text()).toContain('Harbor Jo');
  });

  it('callback_when_discord_is_down_or_refuses_is_a_502_page_and_no_session', async () => {
    for (const failing of [unreachableFetch, rejectingFetch]) {
      fetchFn = failing;
      const res = await get(`${BASE}/auth/callback?code=x&state=s`, { cookie: 'oauth_state=s' });
      expect(res.status).toBe(502);
      expect(await res.text()).toContain('Discord');
      expect(cookie(res, 'sid')).toBeUndefined();
    }
  });

  it('every_sign_in_error_page_offers_to_sign_in_again', async () => {
    const again = `<a href="${BASE}/auth/login">Sign in again</a>`;
    const cancelled = await get(`${BASE}/auth/callback?error=access_denied&state=s`, { cookie: 'oauth_state=s' });
    const stale = await get(`${BASE}/auth/callback?code=x&state=wrong`, { cookie: 'oauth_state=s' });
    fetchFn = unreachableFetch;
    const down = await get(`${BASE}/auth/callback?code=x&state=s`, { cookie: 'oauth_state=s' });
    for (const [res, status] of [[cancelled, 400], [stale, 400], [down, 502]] as const) {
      expect(res.status).toBe(status);
      expect(await res.text(), String(status)).toContain(again);
    }
  });

  it('logout_ends_the_session_and_goes_home', async () => {
    const sid = signIn();
    const res = await post(`${BASE}/auth/logout`, {}, { sid });
    expect(res.status).toBe(303);
    expect(res.headers.get('Location')).toBe(`${BASE}/`);
    expect(cookie(res, 'sid')).toContain('Max-Age=0');
    expect(sessionAccount(db, sid, NOW)).toBeNull();
  });
});

describe('claims', () => {
  it('me_and_claiming_redirect_to_sign_in_when_signed_out', async () => {
    for (const res of [await get(`${BASE}/me`), await post(`${BASE}/me/claims`, { name: 'jo' })]) {
      expect(res.status).toBe(303);
      expect(res.headers.get('Location')).toBe(`${BASE}/auth/login`);
    }
    expect(claimsOf(db, DISCORD_USER.id)).toEqual([]);
  });

  it('a_claimed_name_then_counts_for_the_account_on_the_standings', async () => {
    const sid = signIn();
    const res = await post(`${BASE}/me/claims`, { name: ' JO ' }, { sid });
    expect(res.status).toBe(303);
    expect(res.headers.get('Location')).toBe(`${BASE}/me?claim=claimed`);
    const home = await (await get(`${BASE}/`)).text();
    expect(home).toContain('Harbor Jo');
    expect(home).toContain(`href="${playerPath(`acct:${DISCORD_USER.id}`)}"`);
    expect(home).not.toContain(`href="${playerPath('name:jo')}"`);
    const me = await (await get(`${BASE}/me?claim=claimed`, { sid })).text();
    expect(me).toContain('>jo<');
    expect(me).toContain(`action="${BASE}/me/claims/release"`);
  });

  it('a_name_someone_else_holds_is_taken', async () => {
    await post(`${BASE}/me/claims`, { name: 'jo' }, { sid: signIn('111', 'Someone') });
    const res = await post(`${BASE}/me/claims`, { name: 'Jo' }, { sid: signIn() });
    expect(res.headers.get('Location')).toBe(`${BASE}/me?claim=taken`);
    expect(await (await get(`${BASE}/me?claim=taken`, { sid: signIn() })).text()).toContain('already claimed');
  });

  it('releasing_a_name_gives_it_back', async () => {
    const sid = signIn();
    await post(`${BASE}/me/claims`, { name: 'jo' }, { sid });
    const res = await post(`${BASE}/me/claims/release`, { name: 'jo' }, { sid });
    expect(res.headers.get('Location')).toBe(`${BASE}/me?release=released`);
    expect(claimsOf(db, DISCORD_USER.id)).toEqual([]);
  });

  it('a_post_from_another_origin_is_refused', async () => {
    const sid = signIn();
    const res = await post(`${BASE}/me/claims`, { name: 'jo' }, { sid, origin: 'https://evil.test' });
    expect(res.status).toBe(403);
    expect(claimsOf(db, DISCORD_USER.id)).toEqual([]);
    const ok = await post(`${BASE}/me/claims`, { name: 'jo' }, { sid, origin: PUBLIC_URL });
    expect(ok.status).toBe(303);
  });

  it('this_was_me_shows_only_to_signed_in_users_on_unclaimed_human_seats', async () => {
    const path = `${BASE}/games/${GAME_A_ID}`;
    expect(await (await get(path)).text()).not.toContain('This was me');
    const sid = signIn();
    const before = await (await get(path, { sid })).text();
    expect(before.match(/This was me/g)).toHaveLength(3);
    const res = await post(`${path}/claim`, { slot: '0' }, { sid });
    expect(res.status).toBe(303);
    expect(res.headers.get('Location')).toBe(`${path}?claim=claimed`);
    expect(claimsOf(db, DISCORD_USER.id)).toEqual(['jo']);
    const after = await (await get(`${path}?claim=claimed`, { sid })).text();
    expect(after.match(/This was me/g)).toHaveLength(2);
  });

  it('claiming_a_computer_or_unknown_seat_is_a_400_and_an_unknown_game_a_404', async () => {
    const sid = signIn();
    for (const slot of ['3', '99', 'x', '']) {
      expect((await post(`${BASE}/games/${GAME_A_ID}/claim`, { slot }, { sid })).status, slot).toBe(400);
    }
    expect((await post(`${BASE}/games/nope/claim`, { slot: '0' }, { sid })).status).toBe(404);
    expect(claimsOf(db, DISCORD_USER.id)).toEqual([]);
  });
});
