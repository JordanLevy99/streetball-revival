/** The site's settings, read once from the environment at startup. */
export type Config = {
  /** Where the site is mounted, e.g. `/streetball`; `''` at the root. Never ends in `/`. */
  basePath: string;
  /** The public origin (plus any proxy prefix) without a trailing `/`, e.g. `https://jordanlevy.xyz`. */
  publicUrl: string;
  port: number;
  dbPath: string;
  resultsDir: string;
  discordClientId: string;
  discordClientSecret: string;
  /** Whether cookies carry `Secure`; off only for plain-HTTP local runs. */
  secureCookies: boolean;
};

type Env = Record<string, string | undefined>;

const DEFAULT_BASE_PATH = '/streetball';
const DEFAULT_PORT = 3020;
const MAX_PORT = 65535;

const REQUIRED = ['PUBLIC_URL', 'DB_PATH', 'RESULTS_DIR', 'DISCORD_CLIENT_ID', 'DISCORD_CLIENT_SECRET'] as const;

/**
 * Builds the config from `env` (normally `process.env`). Throws one error
 * naming every missing required variable, or naming `PUBLIC_URL` or `PORT` if
 * it is malformed. An empty value counts as missing.
 */
export function loadConfig(env: Env): Config {
  const required = _requireAll(env);
  return {
    basePath: _basePath(_value(env, 'BASE_PATH') ?? DEFAULT_BASE_PATH),
    publicUrl: _publicUrl(required.PUBLIC_URL),
    port: _port(_value(env, 'PORT')),
    dbPath: required.DB_PATH,
    resultsDir: required.RESULTS_DIR,
    discordClientId: required.DISCORD_CLIENT_ID,
    discordClientSecret: required.DISCORD_CLIENT_SECRET,
    secureCookies: _secureCookies(_value(env, 'SECURE_COOKIES')),
  };
}

/** The trimmed value of `name`, or undefined if unset or blank. */
function _value(env: Env, name: string): string | undefined {
  const value = env[name]?.trim();
  return value ? value : undefined;
}

function _requireAll(env: Env): Record<(typeof REQUIRED)[number], string> {
  const missing = REQUIRED.filter((name) => _value(env, name) === undefined);
  if (missing.length > 0) {
    throw new Error(`Missing required environment variables: ${missing.join(', ')}`);
  }
  return Object.fromEntries(REQUIRED.map((name) => [name, _value(env, name)])) as Record<
    (typeof REQUIRED)[number],
    string
  >;
}

/** `games/streetball/` → `/games/streetball`; `/` → `''` (the root). */
function _basePath(raw: string): string {
  const trimmed = _stripTrailingSlashes(raw);
  if (trimmed === '') return '';
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
}

function _stripTrailingSlashes(value: string): string {
  return value.replace(/\/+$/, '');
}

/** An absolute http(s) URL without trailing slashes; anything else would break every form's origin check. */
function _publicUrl(raw: string): string {
  if (!['http:', 'https:'].includes(_protocol(raw))) {
    throw new Error(`PUBLIC_URL must be an absolute http(s) URL, got "${raw}"`);
  }
  return _stripTrailingSlashes(raw);
}

/** The URL's scheme, e.g. `https:`, or `''` if it doesn't parse as an absolute URL. */
function _protocol(raw: string): string {
  return URL.canParse(raw) ? new URL(raw).protocol : '';
}

function _port(raw: string | undefined): number {
  if (raw === undefined) return DEFAULT_PORT;
  const port = /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!(port >= 1 && port <= MAX_PORT)) {
    throw new Error(`PORT must be a whole number from 1 to ${MAX_PORT}, got "${raw}"`);
  }
  return port;
}

/** On unless set to `false` or `0` (any case). */
function _secureCookies(raw: string | undefined): boolean {
  if (raw === undefined) return true;
  return !['false', '0'].includes(raw.toLowerCase());
}
