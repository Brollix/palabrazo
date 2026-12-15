# Palabrazo

An online multiplayer word game in Spanish, played on a board with no edges.

Create a room, share the link or its 4-character code, and play from any browser. There are no accounts, no build step and no npm dependencies: just Node.js and plain JavaScript. The interface is in Rioplatense Spanish.

![A game in progress](docs/game.png)

## Features

- **Endless board.** It grows as you play, with pan and zoom. The premium squares repeat in every direction.
- **No player limit.** The bag is sized for the group and the target score, based on simulated games.
- **Rooms.** The host picks the score to win, the rack size, the time per turn, the blanks, the bonus for using every tile and how strict the dictionary is. The game starts when 75% of the connected players are ready. After a game everybody goes back to the same room, with the same code and the wins so far.
- **Late joiners welcome.** Anyone who arrives mid-game plays in the next turn, starting from 0 points. The host can close the room.
- **See the others play.** The tiles somebody is placing show up face down on everyone else's board.
- **Chat and reactions.** Messages and moves share one feed, and everything in it can get an emoji.
- **A real dictionary.** 823,958 Spanish word forms: conjugations (including *voseo*), attached pronouns, plurals, diminutives and common loanwords. Acronyms, brands and abbreviations are left out. See [where the words come from](dict/README.md).
- **Cross-word checks.** Every word a move forms is highlighted and checked before you play it.
- **Rejecting a move.** When the dictionary is not strict, players can reject the last move. With two players it is immediate. With more, 2/3 of the other players have to vote for it.
- **Rules at hand.** One button opens them over the game, along with how the current one ends.
- **Works on phones.** Drag tiles and pinch to zoom.

![The room, where the host sets the options](docs/lobby.png)

<img src="docs/phone.png" alt="The same game on a phone" width="300">
