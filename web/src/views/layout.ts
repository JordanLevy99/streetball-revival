import { html, raw } from 'hono/html';

/** Markup built with Hono's `html` tag: every interpolated value is escaped. */
export type Markup = ReturnType<typeof html>;

/** The nav entries; a page names the one it belongs to. */
export type NavItem = 'standings' | 'h2h' | 'play' | 'me';

/** What a page hands the layout: its tab title, its nav entry and its body. */
export type Page = { title: string; nav?: NavItem; body: Markup };

/** The signed-in person, as the nav shows them. */
export type Viewer = { name: string; avatarUrl: string | null };

const SITE_NAME = 'Streetball';

/**
 * Discord's CDN URL for an avatar, or null unless the id is a snowflake and
 * the hash looks like one of Discord's (hex, `a_` when animated).
 */
export function avatarUrl(discordId: string, hash: string | null | undefined): string | null {
  if (!hash || !/^\d+$/.test(discordId) || !/^(a_)?[0-9a-f]+$/.test(hash)) return null;
  return `https://cdn.discordapp.com/avatars/${discordId}/${hash}.webp?size=64`;
}

/** A whole HTML document: head, header with nav, the page's body. */
export function layout(base: string, page: Page, viewer: Viewer | null): Markup {
  const title = page.title === SITE_NAME ? SITE_NAME : `${page.title} · ${SITE_NAME}`;
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${title}</title>
<style>${raw(STYLES)}</style>
</head>
<body>
<header><div class="bar">
<a class="brand" href="${base}/">${raw(BALL_ICON)}<span>${SITE_NAME}</span></a>
${_nav(base, page.nav, viewer)}
</div></header>
<main>
${page.body}
</main>
</body>
</html>`;
}

function _nav(base: string, current: NavItem | undefined, viewer: Viewer | null): Markup {
  return html`<nav aria-label="Site">
<a href="${base}/"${_current(current, 'standings')}>Standings</a>
<a href="${base}/#recent">Recent</a>
<a href="${base}/h2h"${_current(current, 'h2h')}>Head-to-head</a>
<a href="${base}/play"${_current(current, 'play')}>Play</a>
${_account(base, current, viewer)}
</nav>`;
}

function _account(base: string, current: NavItem | undefined, viewer: Viewer | null): Markup {
  if (viewer === null) return html`<a class="account" href="${base}/auth/login">Sign in</a>`;
  const avatar = viewer.avatarUrl === null ? '' : html`<img class="avatar" src="${viewer.avatarUrl}" alt="">`;
  return html`<a class="account" href="${base}/me"${_current(current, 'me')}>${avatar}<span>${viewer.name}</span></a>`;
}

function _current(current: NavItem | undefined, item: NavItem): Markup | '' {
  return current === item ? html` aria-current="page"` : '';
}

/** A basketball, drawn inline so the page loads nothing else. */
const BALL_ICON = `<svg class="ball" viewBox="0 0 24 24" width="26" height="26" aria-hidden="true">
<circle cx="12" cy="12" r="10.5" fill="#e07a32" stroke="#6b3412" stroke-width="1.3"/>
<path d="M1.5 12h21M12 1.5v21M5 4.3c3.4 3.6 3.4 11.8 0 15.4M19 4.3c-3.4 3.6-3.4 11.8 0 15.4" fill="none" stroke="#6b3412" stroke-width="1.3"/>
</svg>`;

const STYLES = `
:root{--bg:#faf9f6;--fg:#1d1d1f;--muted:#66666d;--line:#e2dfd7;--card:#fff;--accent:#b8501a;--on-accent:#fff;--win:#1d7536;--loss:#a8322d;color-scheme:light dark}
@media (prefers-color-scheme:dark){:root{--bg:#141416;--fg:#ececef;--muted:#a0a0a8;--line:#2e2e34;--card:#1d1d21;--accent:#f0904f;--on-accent:#1a1a1a;--win:#63c983;--loss:#f08080}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",sans-serif}
a{color:var(--accent)}
header{border-bottom:1px solid var(--line);background:var(--card)}
.bar,main{max-width:58rem;margin:0 auto;padding:0 1rem}
.bar{display:flex;flex-wrap:wrap;align-items:center;gap:.5rem 1.5rem;padding-top:.7rem;padding-bottom:.7rem}
.brand{display:flex;align-items:center;gap:.5rem;font-weight:700;font-size:1.1rem;color:var(--fg);text-decoration:none}
nav{display:flex;flex-wrap:wrap;align-items:center;gap:.25rem 1.1rem;flex:1}
nav a{color:var(--muted);text-decoration:none}
nav a:hover,nav a[aria-current]{color:var(--fg)}
nav a[aria-current]{font-weight:600}
.account{margin-left:auto;display:inline-flex;align-items:center;gap:.4rem}
main{padding-top:1.25rem;padding-bottom:3rem}
h1{font-size:1.6rem;line-height:1.25;margin:.25rem 0 1rem;display:flex;align-items:center;gap:.6rem;flex-wrap:wrap}
h2{font-size:1.15rem;margin:2.25rem 0 .75rem}
h3{font-size:1rem;margin:1.5rem 0 .5rem}
p{margin:.5rem 0 1rem}
.muted{color:var(--muted)}
.avatar{width:1.6rem;height:1.6rem;border-radius:50%;vertical-align:middle;margin-right:.4rem}
h1 .avatar{width:2.5rem;height:2.5rem;margin:0}
.account .avatar{margin:0}
.scroll{overflow-x:auto;-webkit-overflow-scrolling:touch;margin:0 0 1rem}
table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}
th,td{padding:.45rem .6rem;text-align:right;border-bottom:1px solid var(--line);white-space:nowrap}
th{font-size:.78rem;font-weight:600;color:var(--muted);text-transform:uppercase;letter-spacing:.03em}
th abbr{text-decoration:none;cursor:help}
.l{text-align:left}
td.l a{text-decoration:none;font-weight:500}
td.l a:hover{text-decoration:underline}
.win{color:var(--win);font-weight:600}
.loss{color:var(--loss)}
.tag{font-size:.8rem;color:var(--muted);margin-left:.35rem}
.facts{display:flex;flex-wrap:wrap;gap:.75rem;margin:0 0 1rem;padding:0;list-style:none}
.facts li{background:var(--card);border:1px solid var(--line);border-radius:.5rem;padding:.5rem .9rem;min-width:6.5rem}
.facts b{display:block;font-size:1.25rem;font-variant-numeric:tabular-nums}
.facts span{font-size:.8rem;color:var(--muted)}
.notice{background:var(--card);border:1px solid var(--line);border-left:3px solid var(--accent);border-radius:.4rem;padding:.6rem .9rem}
.score{font-variant-numeric:tabular-nums}
form.inline{display:inline;margin:0}
.row{display:flex;flex-wrap:wrap;align-items:end;gap:.6rem;margin:0 0 1rem}
label{display:flex;flex-direction:column;gap:.2rem;font-size:.85rem;color:var(--muted)}
input,select{font:inherit;color:var(--fg);background:var(--card);border:1px solid var(--line);border-radius:.4rem;padding:.4rem .55rem;max-width:100%}
button{font:inherit;color:var(--fg);background:var(--card);border:1px solid var(--line);border-radius:.4rem;padding:.35rem .8rem;cursor:pointer}
button.primary{background:var(--accent);border-color:var(--accent);color:var(--on-accent)}
button.small{font-size:.8rem;padding:.15rem .55rem}
ol.steps{padding-left:1.25rem}
ol.steps li{margin:.6rem 0}
ul.names{list-style:none;padding:0}
ul.names li{display:flex;align-items:center;justify-content:space-between;gap:1rem;padding:.45rem 0;border-bottom:1px solid var(--line);max-width:28rem}
details{margin:1.5rem 0}
summary{cursor:pointer;color:var(--accent);font-weight:600}
`;
