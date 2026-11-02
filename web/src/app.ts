import type { DatabaseSync } from 'node:sqlite';
import { type Context, Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { CookieOptions } from 'hono/utils/cookie';
import type { ContentfulStatusCode } from 'hono/utils/http-status';

import { DiscordError, type DiscordIdentity, authorizeUrl, exchangeCode, fetchIdentity } from './auth/discord.ts';
import {
  OAUTH_STATE_MAX_AGE_S,
  SESSION_MAX_AGE_S,
  createSession,
  endSession,
  newOAuthState,
  sameState,
  sessionAccount,
  upsertAccount,
} from './auth/sessions.ts';
import { claimName, claimsOf, releaseName } from './claims.ts';
import type { Config } from './config.ts';
import { game, headToHead, player, recentGames, standings } from './db/queries.ts';
import { type Page, avatarUrl, layout } from './views/layout.ts';
import { gamePage, headToHeadPage, homePage, mePage, messagePage, playPage, playerPage } from './views/pages.ts';

/** What the site needs from the outside world; tests pass fakes for `fetch` and `now`. */
export type AppDeps = { db: DatabaseSync; config: Config; fetch: typeof fetch; now: () => Date };

/** The signed-in Discord account. */
type Account = { discordId: string; name: string; avatar: string | null };

const SESSION_COOKIE = 'sid';
const STATE_COOKIE = 'oauth_state';

/** The site: every page and form, mounted under `config.basePath`. */
export function createApp(deps: AppDeps): Hono {
  const app = new Hono({ strict: false });
  app.use('*', async (c, next) => (_crossOriginPost(deps, c) ? _render(deps, c, _forbidden(deps), 403) : next()));
  const site = app.basePath(deps.config.basePath);
  _pageRoutes(site, deps);
  _authRoutes(site, deps);
  _claimRoutes(site, deps);
  app.notFound((c) => _notFound(deps, c));
  app.onError((error, c) => {
    console.error(error);
    return _render(deps, c, messagePage(deps.config.basePath, 'Something went wrong', 'Try again in a moment.'), 500);
  });
  return app;
}

function _pageRoutes(site: Hono, deps: AppDeps): void {
  const base = deps.config.basePath;
  site.get('/', (c) => _render(deps, c, homePage(base, standings(deps.db), recentGames(deps.db))));
  site.get('/players/:key', (c) => {
    const page = player(deps.db, c.req.param('key'));
    return page === null ? _notFound(deps, c) : _render(deps, c, playerPage(base, page));
  });
  site.get('/h2h', (c) => _headToHead(deps, c));
  site.get('/games/:id', (c) => {
    const page = game(deps.db, c.req.param('id'));
    if (page === null) return _notFound(deps, c);
    const view = { canClaim: _account(deps, c) !== null, claim: c.req.query('claim') };
    return _render(deps, c, gamePage(base, page, view));
  });
  site.get('/play', (c) => _render(deps, c, playPage(base)));
}

function _authRoutes(site: Hono, deps: AppDeps): void {
  site.get('/auth/login', (c) => {
    const state = newOAuthState();
    setCookie(c, STATE_COOKIE, state, _cookieOptions(deps.config, OAUTH_STATE_MAX_AGE_S));
    return c.redirect(authorizeUrl(deps.config, state), 302);
  });
  site.get('/auth/callback', (c) => _callback(deps, c));
  site.post('/auth/logout', (c) => {
    const sid = getCookie(c, SESSION_COOKIE);
    if (sid) endSession(deps.db, sid);
    deleteCookie(c, SESSION_COOKIE, _cookieOptions(deps.config));
    return c.redirect(`${deps.config.basePath}/`, 303);
  });
}

function _claimRoutes(site: Hono, deps: AppDeps): void {
  site.get('/me', (c) => _me(deps, c));
  site.post('/me/claims', (c) =>
    _signedInPost(deps, c, async (account) => {
      const outcome = claimName(deps.db, account.discordId, await _formField(c, 'name'));
      return `/me?claim=${outcome}`;
    }));
  site.post('/me/claims/release', (c) =>
    _signedInPost(deps, c, async (account) => {
      const outcome = releaseName(deps.db, account.discordId, await _formField(c, 'name'));
      return `/me?release=${outcome}`;
    }));
  site.post('/games/:id/claim', (c) => _signedInPost(deps, c, (account) => _claimSeat(deps, c, account)));
}

// ------------------------------------------------------------------- handlers

function _headToHead(deps: AppDeps, c: Context): Response | Promise<Response> {
  const players = standings(deps.db);
  const [a, b] = [c.req.query('a') ?? '', c.req.query('b') ?? ''];
  const known = (key: string) => players.some((p) => p.key === key);
  const result = known(a) && known(b) && a !== b ? headToHead(deps.db, a, b) : null;
  return _render(deps, c, headToHeadPage(deps.config.basePath, { players, a, b, result }));
}

/** Discord sends the browser back here. Any failure is a plain page and no session. */
async function _callback(deps: AppDeps, c: Context): Promise<Response> {
  const expected = getCookie(c, STATE_COOKIE);
  deleteCookie(c, STATE_COOKIE, _cookieOptions(deps.config));
  const { code, state, error } = c.req.query();
  if (error !== undefined) return _signInFailed(deps, c, 400, 'Sign-in was cancelled', 'Nothing changed. You can sign in again any time.');
  if (!code || !sameState(state, expected)) {
    return _signInFailed(deps, c, 400, 'Sign-in didn\'t work', 'That sign-in link is old or was already used. Try signing in again.');
  }
  let identity: DiscordIdentity;
  try {
    identity = await fetchIdentity(await exchangeCode(deps.config, code, deps.fetch), deps.fetch);
  } catch (e) {
    if (!(e instanceof DiscordError)) throw e;
    return _signInFailed(deps, c, 502, 'Sign-in didn\'t work', _discordTrouble(e));
  }
  _startSession(deps, c, identity);
  return c.redirect(`${deps.config.basePath}/me`, 302);
}

function _startSession(deps: AppDeps, c: Context, identity: DiscordIdentity): void {
  const now = deps.now();
  upsertAccount(deps.db, identity, now);
  const sid = createSession(deps.db, identity.id, now);
  setCookie(c, SESSION_COOKIE, sid, _cookieOptions(deps.config, SESSION_MAX_AGE_S));
}

function _discordTrouble(error: DiscordError): string {
  return error.kind === 'unreachable'
    ? 'Discord didn\'t answer. Try again in a minute.'
    : 'Discord didn\'t accept the sign-in. Try again in a minute.';
}

function _me(deps: AppDeps, c: Context): Response | Promise<Response> {
  const account = _account(deps, c);
  if (account === null) return _toSignIn(deps, c);
  const key = `acct:${account.discordId}`;
  return _render(deps, c, mePage(deps.config.basePath, {
    name: account.name,
    names: claimsOf(deps.db, account.discordId),
    playerKey: player(deps.db, key) === null ? null : key,
    claim: c.req.query('claim'),
    release: c.req.query('release'),
  }));
}

/** Claims the name a game's human seat played under. Returns where to go next, or the error page. */
async function _claimSeat(deps: AppDeps, c: Context, account: Account): Promise<string | Response> {
  const page = game(deps.db, c.req.param('id') ?? '');
  if (page === null) return _notFound(deps, c);
  const slot = await _formField(c, 'slot');
  const seat = /^\d+$/.test(slot) ? page.people.find((p) => p.slot === Number(slot)) : undefined;
  if (seat === undefined) {
    const text = 'Only a person\'s seat in this game can be claimed.';
    return _render(deps, c, messagePage(deps.config.basePath, 'That seat can\'t be claimed', text), 400);
  }
  const outcome = claimName(deps.db, account.discordId, seat.displayName);
  return `/games/${encodeURIComponent(page.meta.id)}?claim=${outcome}`;
}

// -------------------------------------------------------------------- helpers

/**
 * Runs a form post that needs a session: signed out goes to sign-in; `act`
 * returns a path under the base to redirect to (303), or a response of its own.
 */
async function _signedInPost(
  deps: AppDeps,
  c: Context,
  act: (account: Account) => Promise<string | Response>,
): Promise<Response> {
  const account = _account(deps, c);
  if (account === null) return _toSignIn(deps, c);
  const next = await act(account);
  return typeof next === 'string' ? c.redirect(`${deps.config.basePath}${next}`, 303) : next;
}

/** The account signed in with this request's `sid` cookie, if any. */
function _account(deps: AppDeps, c: Context): Account | null {
  const sid = getCookie(c, SESSION_COOKIE);
  const discordId = sid ? sessionAccount(deps.db, sid, deps.now()) : null;
  if (discordId === null) return null;
  const row = deps.db.prepare('SELECT display_name, avatar FROM accounts WHERE discord_id = ?').get(discordId);
  if (row === undefined) return null;
  return { discordId, name: row.display_name as string, avatar: row.avatar as string | null };
}

function _render(deps: AppDeps, c: Context, page: Page, status: ContentfulStatusCode = 200): Response | Promise<Response> {
  const account = _account(deps, c);
  const viewer = account && { name: account.name, avatarUrl: avatarUrl(account.discordId, account.avatar) };
  return c.html(layout(deps.config.basePath, page, viewer), status);
}

function _notFound(deps: AppDeps, c: Context): Response | Promise<Response> {
  const text = 'There\'s nothing here. The link may be old or mistyped.';
  return _render(deps, c, messagePage(deps.config.basePath, 'Not found', text), 404);
}

/** A sign-in error page, with a link to try again. */
function _signInFailed(deps: AppDeps, c: Context, status: 400 | 502, heading: string, text: string): Response | Promise<Response> {
  const again = { path: '/auth/login', label: 'Sign in again' };
  return _render(deps, c, messagePage(deps.config.basePath, heading, text, again), status);
}

function _forbidden(deps: AppDeps): Page {
  return messagePage(deps.config.basePath, 'That didn\'t work', 'This form came from another site, so it was ignored.');
}

function _toSignIn(deps: AppDeps, c: Context): Response {
  return c.redirect(`${deps.config.basePath}/auth/login`, 303);
}

/** CSRF backstop behind SameSite=Lax: a POST whose Origin is present must be our own. */
function _crossOriginPost(deps: AppDeps, c: Context): boolean {
  const origin = c.req.header('Origin');
  return c.req.method === 'POST' && origin !== undefined && origin !== new URL(deps.config.publicUrl).origin;
}

async function _formField(c: Context, name: string): Promise<string> {
  const value = (await c.req.parseBody())[name];
  return typeof value === 'string' ? value : '';
}

/** The attributes both cookies share; `maxAge` omitted when deleting. */
function _cookieOptions(config: Config, maxAge?: number): CookieOptions {
  return {
    path: config.basePath || '/',
    httpOnly: true,
    secure: config.secureCookies,
    sameSite: 'Lax',
    ...(maxAge === undefined ? {} : { maxAge }),
  };
}
