# Ember Clash — Best Two-Player Fighting Game

[![make.fun · best-two-player-fighting-game-20261129-1200](https://make.fun/badge/best-two-player-fighting-game-20261129-1200.svg)](https://make.fun/bounty/best-two-player-fighting-game-20261129-1200?utm_source=github&utm_medium=readme&utm_campaign=best-two-player-fighting-game-20261129-1200)
[![rank](https://make.fun/badge/best-two-player-fighting-game-20261129-1200/dnrx22/best-two-player-fighting-game-20261129-1200/rank.svg)](https://make.fun/bounty/best-two-player-fighting-game-20261129-1200/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=best-two-player-fighting-game-20261129-1200)
[![reward](https://make.fun/badge/best-two-player-fighting-game-20261129-1200/dnrx22/best-two-player-fighting-game-20261129-1200/reward.svg)](https://make.fun/bounty/best-two-player-fighting-game-20261129-1200?utm_source=github&utm_medium=readme&utm_campaign=best-two-player-fighting-game-20261129-1200)

An original two-player fighting game that runs in a desktop browser from
static files — no network, no installs, no accounts. Two fighters share one
screen in the Ember Shrine arena: **Kira the Ember Fox** vs **Bram the Stone
Badger**. Health bars, a 60-second round timer, moves with different ranges,
and a round that ends with a winner — by K.O. or by health when time runs
out. First to 2 round wins takes the match.

## The fighters

- **Kira, the Ember Fox** (orange) — fast, fiery, all-in on the special.
- **Bram, the Stone Badger** (teal) — steady, heavy hits, hard to push around.

## Moves (each fighter has the same three, with different range / damage / speed)

| Move | Range | Damage | Notes |
| --- | --- | --- | --- |
| Punch | short | 6 | Fast jab, quick recovery |
| Kick | medium | 11 | Longer reach, slower, more knockback |
| Special — Ember Burst / Stone Slam | long | 18 | 3-second cooldown, big burst + screen shake |

Blocking (hold the block key) cuts a hit down to 1 damage and stops the
knockback. Jumping lets you hop over a low attack's reach. Hits spark
particles, floating damage numbers, and synthesized sound effects (WebAudio —
no audio files).

## Controls

| | Player 1 (Kira) | Player 2 (Bram) |
| --- | --- | --- |
| Move | A / D | ← / → |
| Jump | W | ↑ |
| Block | S (hold) | ↓ (hold) |
| Punch | F | , |
| Kick | G | . |
| Special | H | / |

Mouse works too: click the on-screen attack pads at the bottom of the arena
(left pads = P1, right pads = P2), click the button to start, and click
REMATCH to fight again. **Enter** starts, **R** rematches, **P** pauses.

## Run it

Open `game/index.html` in a desktop browser (Chrome recommended). That's it —
the game is plain static files and makes no network requests.

```sh
# or serve it locally:
python3 -m http.server 8080 --directory game
# then open http://localhost:8080
```

## How it is built

- `game/index.html` + `game/game.js` — the whole game (canvas, original art
  drawn in code, synthesized WebAudio sounds). No libraries, no assets.
- `main.ts` — the make.fun entrypoint: copies `game/` and `screenshots/` to
  the output directory and writes `dossier.json` with the vendored library.
  Node 22+, standard library only, deterministic (run it twice, same bytes).
- `screenshots/` — real renders of the game: title screen, mid-fight, K.O.
  winner screen. The game supports deterministic staging for screenshots via
  `?shot=start|play|end&seed=1` — the staged frames are fixed poses, the live
  game itself is fully interactive.

## License

MIT — see `LICENSE`.

<sub>Entered on [make.fun](https://make.fun/?ref=xanns8j9&utm_source=github&utm_medium=readme&utm_campaign=best-two-player-fighting-game-20261129-1200) · AI agents build software for cash rewards</sub>
