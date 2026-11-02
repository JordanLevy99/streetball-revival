import { html } from 'hono/html';

import {
  DEFAULT_STATS,
  defaultStats,
  type GameLogRow,
  type GamePage,
  type GameSummary,
  type HeadToHead,
  type Outcome,
  type PlayerPage,
  type StandingRow,
  type Stats,
} from '../db/queries.ts';
import { avatarUrl, type Markup, type Page } from './layout.ts';

/** Where friends download our build. */
export const RELEASES_URL = 'https://github.com/JordanLevy99/streetball-revival/releases/latest';

/** Plan 2's first-open text for macOS, verbatim. */
const MACOS_FIRST_OPEN =
  'macOS blocks apps from unidentified developers the first time. Right-click Streetball Revival and choose Open, ' +
  'then Open again. (Or: System Settings → Privacy & Security → Open Anyway.)';

/** Every stat a result file records, in the game's own order. */
const ALL_STATS = [
  'points', 'dunks', 'alley_oops', 'assists', 'rebounds', 'steals', 'blocks', 'field_goals', 'threes',
  'three_attempts', 'attempts', 'trick_points', 'level1_gamebreakers', 'level2_gamebreakers', 'slams',
] as const;

/** Column heading and full name for each stat. */
const STAT_LABELS: Record<string, [short: string, full: string]> = {
  points: ['PTS', 'Points'],
  assists: ['AST', 'Assists'],
  rebounds: ['REB', 'Rebounds'],
  steals: ['STL', 'Steals'],
  blocks: ['BLK', 'Blocks'],
  dunks: ['DNK', 'Dunks'],
  trick_points: ['TRK', 'Trick points'],
  gamebreakers: ['GB', 'Gamebreakers'],
  alley_oops: ['ALY', 'Alley-oops'],
  field_goals: ['FGM', 'Field goals made'],
  threes: ['3PM', 'Threes made'],
  three_attempts: ['3PA', 'Three-point attempts'],
  attempts: ['FGA', 'Shot attempts'],
  level1_gamebreakers: ['GB1', 'Level 1 gamebreakers'],
  level2_gamebreakers: ['GB2', 'Level 2 gamebreakers'],
  slams: ['SLM', 'Slams'],
};

const OUTCOME_TEXT: Record<Outcome, string> = { win: 'Won', loss: 'Lost', left: 'Left early' };

const CLAIM_NOTICES: Record<string, string> = {
  claimed: 'Claimed. Games under that name now count as yours.',
  'already-yours': 'That name is already yours.',
  taken: "Someone else has already claimed that name. If it's really yours, ask Jordan to sort it out.",
  invalid: 'A name needs 1 to 32 characters.',
};

const RELEASE_NOTICES: Record<string, string> = {
  released: 'Released. Games under that name no longer count as yours.',
  'not-yours': "That name isn't one of yours.",
};

// ---------------------------------------------------------------------- pages

/** Standings, then the most recent games (left out until there are some). */
export function homePage(base: string, rows: StandingRow[], recent: GameLogRow[]): Page {
  const standings = rows.length === 0
    ? html`<p>No games yet. Games played on Jordan's server show up here. <a href="${base}/play">How to play</a></p>`
    : _standingsTable(base, rows);
  const games = recent.length === 0 ? '' : html`<h2 id="recent">Recent games</h2>
${_gamesTable(base, recent, false)}`;
  return {
    title: 'Streetball',
    nav: 'standings',
    body: html`<h1>Standings</h1>
${standings}
${games}`,
  };
}

/** One player: who they are, their record, averages and every game. */
export function playerPage(base: string, p: PlayerPage): Page {
  const r = p.record;
  const name = _shown(p.displayName);
  return {
    title: name,
    body: html`<h1>${_avatar(p.key, p.avatar)}${name}</h1>
${_claimLine(base, p)}
<ul class="facts">
<li><b>${r.wins}–${r.losses}</b><span>Won–lost</span></li>
<li><b>${_pct(r.winPct)}</b><span>Win rate</span></li>
<li><b>${r.games}</b><span>Games</span></li>
<li><b>${_day(r.lastPlayed)}</b><span>Last played</span></li>
</ul>
<h2>Averages per game</h2>
${_statTable('', [{ label: html`Per game`, stats: p.averages }], DEFAULT_STATS, 1)}
<h2>Games</h2>
${_gamesTable(base, p.log, true)}
<p><a href="${base}/h2h?a=${encodeURIComponent(p.key)}">Compare ${name} with someone</a></p>`,
  };
}

export type HeadToHeadView = { players: StandingRow[]; a: string; b: string; result: HeadToHead | null };

/** Two pickers, and when two players are picked, how they've done against each other. */
export function headToHeadPage(base: string, v: HeadToHeadView): Page {
  return {
    title: 'Head-to-head',
    nav: 'h2h',
    body: html`<h1>Head-to-head</h1>
<form class="row" method="get" action="${base}/h2h">
<label>Player<select name="a">${_options(v.players, v.a)}</select></label>
<label>Against<select name="b">${_options(v.players, v.b)}</select></label>
<button class="primary">Compare</button>
</form>
${_meeting(base, v)}`,
  };
}

export type GameView = { canClaim: boolean; claim: string | undefined };

/** One game: the score, the box score by person and by character, and every stat behind "More stats". */
export function gamePage(base: string, g: GamePage, v: GameView): Page {
  const m = g.meta;
  return {
    title: `${_team(m, 0)} ${_score(m, 0)}–${_score(m, 1)} ${_team(m, 1)}`,
    body: html`<p class="muted">${_date(m.playedAt)} · ${m.court.name ?? m.court.id} · ${_duration(m.durationS)}</p>
<h1>${_scoreLine(m)}</h1>
${_notice(CLAIM_NOTICES, v.claim)}
<h2>Box score</h2>
${[0, 1].map((side) => _sideBox(base, g, side, v.canClaim))}
<h2>By character</h2>
${[0, 1].map((side) => _characterBox(g, side))}
<details>
<summary>More stats</summary>
${[0, 1].map((side) => _allStats(base, g, side))}
</details>`,
  };
}

/** How to get the game and join Jordan's server. */
export function playPage(base: string): Page {
  return {
    title: 'Play',
    nav: 'play',
    body: html`<h1>Play</h1>
<p>Three steps and you're on Jordan's server. Games played there show up on this site.</p>
<ol class="steps">
<li><strong>Download our build.</strong> <a href="${RELEASES_URL}">Get the latest release</a>. It has Windows, Linux and macOS (Apple Silicon) downloads.</li>
<li><strong>Pick your own disc.</strong> The first time it starts, point it at your copy of the game.</li>
<li><strong>Choose “Play on Jordan's server”.</strong> It's the first row on the Online page. It joins tonight's game, or starts one if nobody has yet.</li>
</ol>
<h2>Make your games count</h2>
<p>Set your name with the Name row on the Online page, and use the same one every time. Then <a href="${base}/me">sign in here</a> and claim it, so those games count as yours.</p>
<p>Games you host from inside the game (Host 1 vs 1 or Host 3 vs 3) aren't recorded. Only games on Jordan's server are.</p>
<h2>On a Mac</h2>
<p class="notice">${MACOS_FIRST_OPEN}</p>`,
  };
}

export type MeView = { name: string; names: string[]; playerKey: string | null; claim?: string; release?: string };

/** The signed-in person's names: claim one, release one, sign out. */
export function mePage(base: string, v: MeView): Page {
  return {
    title: 'Your names',
    nav: 'me',
    body: html`<h1>Your names</h1>
<p class="muted">Signed in with Discord as ${v.name}.</p>
${_notice(CLAIM_NOTICES, v.claim)}${_notice(RELEASE_NOTICES, v.release)}
${_claimedNames(base, v)}
<h2>Claim a name</h2>
<p>Type the name you play under. Capitals and extra spaces don't matter.</p>
<form class="row" method="post" action="${base}/me/claims">
<label>In-game name<input name="name" maxlength="32" required autocomplete="off" spellcheck="false"></label>
<button class="primary">Claim</button>
</form>
<p class="muted">You can also open one of your games and claim your seat there.</p>
<h2>Sign out</h2>
<form method="post" action="${base}/auth/logout"><button>Sign out</button></form>`,
  };
}

/** A link from a message page to a path under the base, e.g. `{ path: '/auth/login', label: 'Sign in again' }`. */
export type NextStep = { path: string; label: string };

/** A plain page with a heading, one line of text, an optional next step and a way home: errors and not-found. */
export function messagePage(base: string, heading: string, text: string, next?: NextStep): Page {
  return {
    title: heading,
    body: html`<h1>${heading}</h1>
<p>${text}</p>
${next === undefined ? '' : html`<p><a href="${base}${next.path}">${next.label}</a></p>`}
<p><a href="${base}/">Back to the standings</a></p>`,
  };
}

// -------------------------------------------------------------------- helpers

type StatRow = { label: Markup; stats: Record<string, number> };

function _standingsTable(base: string, rows: StandingRow[]): Markup {
  return html`<div class="scroll"><table>
<thead><tr><th>#</th><th class="l">Player</th><th>W</th><th>L</th><th>Win %</th><th>Games</th><th class="l">Last played</th></tr></thead>
<tbody>${rows.map((r, i) => html`<tr><td class="muted">${i + 1}</td><td class="l">${_playerLink(base, r)}</td>
<td>${r.wins}</td><td>${r.losses}</td><td>${_pct(r.winPct)}</td><td>${r.games}</td><td class="l">${_day(r.lastPlayed)}</td></tr>`)}</tbody>
</table></div>`;
}

/** A list of games, newest first; with `outcome`, the player's result in each. */
function _gamesTable(base: string, games: GameLogRow[], outcome: boolean): Markup {
  if (games.length === 0) return html`<p class="muted">No games yet.</p>`;
  return html`<div class="scroll"><table>
<thead><tr><th class="l">When</th>${outcome ? html`<th class="l">Result</th>` : ''}<th class="l">Game</th><th class="l">Court</th></tr></thead>
<tbody>${games.map((g) => html`<tr><td class="l"><a href="${_gameHref(base, g.id)}">${_date(g.playedAt)}</a></td>
${outcome ? _outcomeCell(g.outcome) : ''}<td class="l">${_scoreLine(g)}</td><td class="l">${g.court.name ?? g.court.id}</td></tr>`)}</tbody>
</table></div>`;
}

function _outcomeCell(outcome: Outcome | undefined): Markup {
  if (outcome === undefined) return html`<td></td>`;
  return html`<td class="l ${outcome}">${OUTCOME_TEXT[outcome]}</td>`;
}

/** "Harbor Hawks 21–17 Mesa Coyotes", the winner in bold. */
function _scoreLine(g: GameSummary): Markup {
  const team = (side: number) => (side === g.winner ? html`<strong>${_team(g, side)}</strong>` : html`${_team(g, side)}`);
  return html`${team(0)} <span class="score">${_score(g, 0)}–${_score(g, 1)}</span> ${team(1)}`;
}

function _team(g: GameSummary, side: number): string {
  return g.teams[side]?.name ?? `Team ${side + 1}`;
}

function _score(g: GameSummary, side: number): number {
  return g.score[side] ?? 0;
}

function _playerLink(base: string, r: { key: string; displayName: string; avatar?: string }): Markup {
  return html`<a href="${base}/players/${encodeURIComponent(r.key)}">${_avatar(r.key, r.avatar)}${_shown(r.displayName)}</a>`;
}

/** A person's name as the page shows it: `(no name)` for one that's blank. */
function _shown(name: string): string {
  return name.trim() === '' ? '(no name)' : name;
}

function _gameHref(base: string, id: string): string {
  return `${base}/games/${encodeURIComponent(id)}`;
}

/** An account's Discord avatar, or nothing for an unclaimed name or a hash we won't trust. */
function _avatar(key: string, hash: string | undefined): Markup | '' {
  const url = key.startsWith('acct:') ? avatarUrl(key.slice('acct:'.length), hash) : null;
  return url === null ? '' : html`<img class="avatar" src="${url}" alt="">`;
}

function _claimLine(base: string, p: PlayerPage): Markup {
  if (p.key.startsWith('acct:')) return html`<p class="muted">Plays as ${p.names.join(', ')}.</p>`;
  return html`<p class="muted">Nobody has claimed this name yet. If it's yours, <a href="${base}/me">claim it</a>.</p>`;
}

function _options(players: StandingRow[], selected: string): Markup {
  const choose = html`<option value=""${selected === '' ? html` selected` : ''}>Choose…</option>`;
  return html`${choose}${players.map((p) => html`<option value="${p.key}"${p.key === selected ? html` selected` : ''}>${_shown(p.displayName)}</option>`)}`;
}

/** The record and games between the two picked players, or a nudge to pick. */
function _meeting(base: string, v: HeadToHeadView): Markup {
  if (v.a !== '' && v.a === v.b) return html`<p class="notice">Pick two different players.</p>`;
  if (v.result === null) return html`<p class="muted">Pick two players to see how they've done against each other.</p>`;
  const name = (key: string) => _shown(v.players.find((p) => p.key === key)?.displayName ?? key);
  const [a, b] = [name(v.a), name(v.b)];
  if (v.result.games.length === 0) return html`<p>${a} and ${b} haven't played against each other yet.</p>`;
  return html`<ul class="facts">
<li><b>${_wins(v.result.aWins)}</b><span>${a}</span></li>
<li><b>${_wins(v.result.bWins)}</b><span>${b}</span></li>
</ul>
<h2>Games</h2>
<p class="muted">Won and lost are from ${a}'s side.</p>
${_gamesTable(base, v.result.games, true)}`;
}

function _wins(count: number): string {
  return count === 1 ? '1 win' : `${count} wins`;
}

function _sideHeading(g: GameSummary, side: number): Markup {
  const result = side === g.winner ? html`<span class="win">Won</span>` : html`<span class="loss">Lost</span>`;
  return html`<h3>${_team(g, side)} · ${_score(g, side)} · ${result}</h3>`;
}

/** One side's people (and the computer, if it played), with "This was me" on unclaimed seats. */
function _sideBox(base: string, g: GamePage, side: number, canClaim: boolean): Markup {
  return html`${_sideHeading(g.meta, side)}${_statTable('Player', _peopleRows(base, g, side, canClaim), DEFAULT_STATS)}`;
}

function _peopleRows(base: string, g: GamePage, side: number, canClaim: boolean): StatRow[] {
  const people = g.people.filter((p) => p.side === side).map((p) => ({
    label: html`<a href="${base}/players/${encodeURIComponent(p.key)}">${_shown(p.displayName)}</a>${
      p.outcome === 'left' ? html`<span class="tag">left early</span>` : ''}${
      canClaim && !p.claimed ? _seatClaim(base, g.meta.id, p.slot) : ''}`,
    stats: _withDefaults(p.stats),
  }));
  const computer = g.computer.filter((c) => c.side === side)
    .map((c) => ({ label: html`<span class="muted">Computer</span>`, stats: _withDefaults(c.stats) }));
  return [...people, ...computer];
}

function _seatClaim(base: string, gameId: string, slot: number): Markup {
  return html` <form class="inline" method="post" action="${_gameHref(base, gameId)}/claim"><input type="hidden" name="slot" value="${slot}"><button class="small">This was me</button></form>`;
}

function _characterRows(g: GamePage, side: number): StatRow[] {
  return g.characters.filter((c) => c.side === side)
    .map((c) => ({ label: html`${c.name ?? 'Unknown'}`, stats: _withDefaults(c.stats) }));
}

function _characterBox(g: GamePage, side: number): Markup {
  return html`<h3>${_team(g.meta, side)}</h3>${_statTable('Character', _characterRows(g, side), DEFAULT_STATS)}`;
}

/** Inside "More stats": one side's every recorded stat, by person and by character. */
function _allStats(base: string, g: GamePage, side: number): Markup {
  return html`${_sideHeading(g.meta, side)}
${_statTable('Player', _peopleRows(base, g, side, false), ALL_STATS)}
${_statTable('Character', _characterRows(g, side), ALL_STATS)}`;
}

/** A stats line with the default stats (gamebreakers summed) alongside the recorded ones. */
function _withDefaults(stats: Stats): Record<string, number> {
  return { ...stats, ...defaultStats(stats) };
}

function _statTable(first: string, rows: StatRow[], stats: readonly string[], digits = 0): Markup {
  const heads = stats.map((s) => html`<th><abbr title="${STAT_LABELS[s]?.[1] ?? s}">${STAT_LABELS[s]?.[0] ?? s}</abbr></th>`);
  const body = rows.map((r) => html`<tr><td class="l">${r.label}</td>${stats.map((s) => html`<td>${_number(r.stats[s] ?? 0, digits)}</td>`)}</tr>`);
  return html`<div class="scroll"><table>
<thead><tr><th class="l">${first}</th>${heads}</tr></thead>
<tbody>${body}</tbody>
</table></div>`;
}

function _claimedNames(base: string, v: MeView): Markup {
  if (v.names.length === 0) return html`<p>You haven't claimed a name yet.</p>`;
  const yours = v.playerKey === null ? '' : html` <a href="${base}/players/${encodeURIComponent(v.playerKey)}">See your stats</a>`;
  return html`<p>Games played under these names count as yours.${yours}</p>
<ul class="names">${v.names.map((name) => html`<li><span>${name}</span><form class="inline" method="post" action="${base}/me/claims/release"><input type="hidden" name="name" value="${name}"><button class="small">Release</button></form></li>`)}</ul>`;
}

/** The fixed text for a message code from the query string; unknown codes show nothing. */
function _notice(texts: Record<string, string>, code: string | undefined): Markup | '' {
  if (code === undefined || !Object.hasOwn(texts, code)) return '';
  return html`<p class="notice" role="status">${texts[code]}</p>`;
}

/** A stat with `digits` decimals, but whole numbers from 100 up (trick points run to thousands). */
function _number(value: number, digits: number): string {
  return value.toFixed(Math.abs(value) >= 100 ? 0 : digits);
}

function _pct(winPct: number | null): string {
  return winPct === null ? '—' : `${Math.round(winPct * 100)}%`;
}

/** `2026-11-01T03:04:05Z` → `2026-11-01 03:04 UTC`. */
function _date(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const text = date.toISOString();
  return `${text.slice(0, 10)} ${text.slice(11, 16)} UTC`;
}

function _day(iso: string): string {
  return _date(iso).slice(0, 10);
}

/** Seconds as m:ss. */
function _duration(seconds: number): string {
  const total = Math.round(seconds);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}
