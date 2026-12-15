# Palabrazo

An online multiplayer word game in Spanish, played on a board with no edges.

Create a room, share the link or its 4-character code, and play from any browser. There are no accounts, no build step and no npm dependencies: just Node.js and plain JavaScript. The interface is in Rioplatense Spanish.

![A game in progress](docs/game.png)

## Features

- **Endless board.** It grows as you play, with pan and zoom. The premium squares repeat in every direction.
- **No player limit.** The bag is sized for the group and the target score, based on simulated games.
- **Rooms.** The host picks the options and the game starts when 75% of the connected players are ready. After a game everybody goes back to the same room, with the same code and the wins so far.
- **Late joiners welcome.** Anyone who arrives mid-game plays in the next turn, starting from 0 points. The host can close the room.
- **Chat and reactions.** Messages and moves share one feed, and everything in it can get an emoji.
- **A real dictionary.** 823,958 Spanish word forms: conjugations (including *voseo*), attached pronouns, plurals, diminutives and common loanwords. Acronyms, brands and abbreviations are left out.
- **Cross-word checks.** Every word a move forms is highlighted and checked before you play it.
- **Rejecting a move.** When the dictionary is not strict, players can reject the last move. Immediate with two players. With more, it takes a vote of 2/3 of the other players.
- **Works on phones.** Drag tiles and pinch to zoom.

![The room, where the host sets the options](docs/lobby.png)

## Run it locally

You need Node.js 22.

```sh
git clone https://github.com/Brollix/palabrazo.git
cd palabrazo
npm start
```

Open <http://localhost:8080>. Games are saved as JSON files in `./data`.

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `8080` | Port to listen on |
| `DATA_DIR` | `./data` | Where games are saved on disk |
| `GCS_BUCKET` | not set | Save games to this Google Cloud Storage bucket instead |
| `VOTE_MS` | `60000` | How long a vote lasts, in milliseconds |
| `ONLINE_MS` | `90000` | Silence after which a player counts as disconnected, in milliseconds |

## Room options

| Option | Values |
| --- | --- |
| Score to win | 100, 150, 200, 250, 300 |
| Tiles per rack | 5, 7, 9 |
| Time per turn | No limit, 30 s, 45 s or 1 minute |
| Blanks per 100 tiles | 0, 2, 4 |
| Bonus for using every tile | 0, 25, 50 |
| Premium squares | On, off |
| Dictionary | Strict, warn only, off |
| Rejecting moves | On, off |

A game also ends when the bag is empty and somebody uses all their tiles, or after three scoreless turns in a row per player.

## How it works

```
server.js            HTTP server, API, storage and game flow
public/game.js       Rules shared by the server and the browser
public/app.js        Web client
dict/                Word list and the files it is built from
tools/build-dict.js  Builds the word list
tools/simulate-bag.js  Bot games that measure how many tiles a target score takes
test/                Tests (Node's built-in test runner)
deploy.ps1           First deploy to Google Cloud Run
.github/workflows/   Tests and deploys every push to main
```

The server checks every move with the same rules the browser uses for its preview. Clients ask for news with a request that the server holds until something changes (25 seconds at most). A room is told about changes once per second at most, so whatever happens closer together goes out as one. That includes what each player is doing: the tiles they are placing show up face down on the other boards, and only their squares are sent, never the letters. This live activity stays in memory and is not saved. Each player is identified by a secret token kept in their browser.

| Request | Purpose |
| --- | --- |
| `POST /api/games` | Create a room |
| `GET /api/games/:id` | Read the game as seen by the player in `X-Token` |
| `POST /api/games/:id/:action` | `join`, `ready`, `config`, `leave`, `kick`, `play`, `exchange`, `pass`, `challenge`, `vote`, `skip`, `lobby`, `lock`, `chat`, `react` |
| `GET /api/words?w=A,B` | Check whether words are in the dictionary |

## Tests

```sh
npm test
```

The server tests start a real server on a free port with a temporary data folder.

## Dictionary

Add words to `dict/add.txt`, remove them in `dict/remove.txt`, then rebuild:

```sh
npm run build:dict
```

See [dict/README.md](dict/README.md) for where the words come from and their license.

## Deploy to Google Cloud Run

With the [gcloud CLI](https://cloud.google.com/sdk/docs/install) signed in and billing enabled on your project:

```powershell
.\deploy.ps1 -Project YOUR_PROJECT_ID
```

The script creates a storage bucket for the games and deploys a single public instance. Keep it at one instance, since running games live in memory.

### Deploy on every push

After that first deploy, `.github/workflows/deploy.yml` runs the tests on every push to `main` and deploys if they pass. It signs in with [Workload Identity Federation](https://github.com/google-github-actions/auth), so there are no keys to store. It needs three repository secrets:

| Secret | Value |
| --- | --- |
| `GCP_PROJECT` | Project ID |
| `GCP_SERVICE_ACCOUNT` | Email of the service account that deploys |
| `GCP_IDENTITY_PROVIDER` | Full name of the workload identity provider |

The service account needs the Cloud Run Source Developer and Service Usage Consumer roles on the project, and Service Account User on the account the service runs as.
