# Streetball site

A small server-rendered site for our group's streetball games. The game server
writes one JSON result file per round; this site imports those files into a
SQLite database and shows standings, players, head-to-head records and each
game's box score. Signing in with Discord lets you claim the in-game names you
play under, so your games add up under one player.

## Setup

Needs Node 22.18 or newer (it runs the TypeScript directly and uses `node:sqlite`).

```sh
npm install
npm test           # Vitest
npm run typecheck  # tsc, no output on success
npm start          # needs the environment below
```

## Environment

| Variable | Required | Meaning |
| --- | --- | --- |
| `PUBLIC_URL` | yes | The public origin the site is reached at, without the base path, e.g. `https://jordanlevy.xyz`. |
| `DB_PATH` | yes | The SQLite database file. Created on first start. |
| `RESULTS_DIR` | yes | The folder the game server writes result files into. Created if missing. |
| `DISCORD_CLIENT_ID` | yes | The Discord application's client id. |
| `DISCORD_CLIENT_SECRET` | yes | The Discord application's client secret. |
| `BASE_PATH` | no, default `/streetball` | Where the site is mounted. `/` mounts it at the root. |
| `PORT` | no, default `3020` | The port to listen on. The site listens on `127.0.0.1` only, behind a reverse proxy. |
| `SECURE_COOKIES` | no, default on | Set to `false` (or `0`) for a plain-HTTP local run; browsers drop `Secure` cookies over HTTP. |

A missing required variable stops the site at startup with a message naming it.
`.env.example` lists the names.

To keep them in a file, copy `.env.example` to `.env` (git-ignored) and fill it
in. Nothing reads it on its own: run `node --env-file=.env --disable-warning=ExperimentalWarning src/main.ts`
locally, or point systemd's `EnvironmentFile=` at it.

Sign-in uses Discord's OAuth2 with the `identify` scope only. Register this
redirect URL on the Discord application:

```
${PUBLIC_URL}${BASE_PATH}/auth/callback
```

In production that is `https://jordanlevy.xyz/streetball/auth/callback`.

## Run it locally

```sh
mkdir -p /tmp/streetball/results
cp test/fixtures/game-a.json /tmp/streetball/results/
RESULTS_DIR=/tmp/streetball/results DB_PATH=/tmp/streetball/site.db \
  PUBLIC_URL=http://localhost:3020 SECURE_COOKIES=false \
  DISCORD_CLIENT_ID=your-client-id DISCORD_CLIENT_SECRET=your-client-secret \
  npm start
```

Open `http://localhost:3020/streetball/`. Sign-in works locally once
`http://localhost:3020/streetball/auth/callback` is also registered on the
Discord application; everything else works with made-up Discord values.

## How results are imported

At startup and every 30 seconds after, the site reads each `*.json` file
directly in `RESULTS_DIR`:

- A file that imports, or a game already imported, moves to `imported/`.
- A file that can't be read, isn't valid JSON or isn't a schema-1 result moves
  to `rejected/`. The other files still import.
- Files still being written (`*.json.tmp`) and anything else are left alone.

Each game is keyed by its `id`, so dropping the same file in twice is harmless.
The log gets one line when a check moved something and stays quiet otherwise.
To retry a rejected file, fix it and move it back into `RESULTS_DIR`.
