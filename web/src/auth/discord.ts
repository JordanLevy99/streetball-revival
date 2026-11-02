import type { Config } from '../config.ts';

/** Who signed in, as Discord tells it. `avatar` is Discord's avatar hash (views build the CDN URL). */
export type DiscordIdentity = { id: string; name: string; avatar: string | null };

/**
 * Why a call to Discord failed: `rejected` (Discord answered non-2xx; `status`
 * says how), `unreachable` (no answer: network down or timed out) or
 * `malformed` (an answer we can't read). Messages never carry secrets or tokens.
 */
export type DiscordFailure = 'rejected' | 'unreachable' | 'malformed';

export class DiscordError extends Error {
  readonly kind: DiscordFailure;
  /** Discord's HTTP status, for `rejected` only. */
  readonly status: number | undefined;

  constructor(kind: DiscordFailure, message: string, status?: number, options?: ErrorOptions) {
    super(message, options);
    this.name = 'DiscordError';
    this.kind = kind;
    this.status = status;
  }
}

const AUTHORIZE_URL = 'https://discord.com/oauth2/authorize';
const TOKEN_URL = 'https://discord.com/api/oauth2/token';
const ME_URL = 'https://discord.com/api/users/@me';

/** How long to wait for Discord before giving up as unreachable. */
const TIMEOUT_MS = 10_000;

/** Where Discord sends the browser back to: `${publicUrl}${basePath}/auth/callback`. */
export function redirectUri(cfg: Config): string {
  return `${cfg.publicUrl}${cfg.basePath}/auth/callback`;
}

/** The Discord page that asks the user to sign in (scope `identify` only). */
export function authorizeUrl(cfg: Config, state: string): string {
  const params = new URLSearchParams({
    client_id: cfg.discordClientId,
    response_type: 'code',
    scope: 'identify',
    redirect_uri: redirectUri(cfg),
    state,
    prompt: 'none',
  });
  return `${AUTHORIZE_URL}?${params}`;
}

/** Trades the callback's `code` for an access token. Throws DiscordError. */
export async function exchangeCode(cfg: Config, code: string, fetchFn: typeof fetch): Promise<string> {
  const body = new URLSearchParams({
    client_id: cfg.discordClientId,
    client_secret: cfg.discordClientSecret,
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri(cfg),
  });
  const reply = await _requestJson(fetchFn, 'token exchange', TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  return _string(reply, 'access_token', 'token exchange');
}

/** Reads the signed-in user. `name` is their display name, else their username. Throws DiscordError. */
export async function fetchIdentity(token: string, fetchFn: typeof fetch): Promise<DiscordIdentity> {
  const user = await _requestJson(fetchFn, 'user lookup', ME_URL, {
    method: 'GET',
    headers: { Authorization: `Bearer ${token}` },
  });
  return {
    id: _string(user, 'id', 'user lookup'),
    name: _optionalString(user, 'global_name') ?? _string(user, 'username', 'user lookup'),
    avatar: _optionalString(user, 'avatar'),
  };
}

/** Sends one request and parses a 2xx JSON object; any other outcome is a DiscordError. */
async function _requestJson(
  fetchFn: typeof fetch,
  what: string,
  url: string,
  init: RequestInit,
): Promise<Record<string, unknown>> {
  const headers = new Headers(init.headers);
  headers.set('Accept', 'application/json');
  let response: Response;
  try {
    response = await fetchFn(url, { ...init, headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (cause) {
    throw new DiscordError('unreachable', `Discord ${what}: no response`, undefined, { cause });
  }
  if (!response.ok) {
    throw new DiscordError('rejected', `Discord ${what}: HTTP ${response.status}`, response.status);
  }
  return _parseObject(response, what);
}

async function _parseObject(response: Response, what: string): Promise<Record<string, unknown>> {
  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    throw new DiscordError('malformed', `Discord ${what}: reply is not JSON`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new DiscordError('malformed', `Discord ${what}: reply is not an object`);
  }
  return parsed as Record<string, unknown>;
}

/** A required non-empty string field; names the field, never its value. */
function _string(object: Record<string, unknown>, key: string, what: string): string {
  const value = _optionalString(object, key);
  if (value === null) throw new DiscordError('malformed', `Discord ${what}: reply has no ${key}`);
  return value;
}

function _optionalString(object: Record<string, unknown>, key: string): string | null {
  const value = object[key];
  return typeof value === 'string' && value !== '' ? value : null;
}
