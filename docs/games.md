# Games

★ Play. To make your own, see [build-a-game.md](build-a-game.md). Code: `src/sim/games/` (rules, no React), `src/components/GamePlay.tsx`
(screens and HUD), `src/lib/playLog.ts` (scores, on this device only).

## Why these

Star Trail had one loop (catch, count, repeat) with nothing at stake, so it
suited a 4-year-old and nobody else. The world already had the exciting parts:
real roofs, bridges, trees and sea to hit, and a flight model with skill in it.

| Finding | What we did |
| --- | --- |
| Close passes are the thrill in flying games, but a multiplier that dies with you teaches people to play safe ([Superflight players](https://steamcommunity.com/app/732430/discussions/0/1486613649677081970)) | Skimming is the only big source of boost, and the clock forces you to need it. A crash halves the combo and never takes points |
| Adults and children in one game need different roles or rules, not the same ones ([Pais & Gonçalves](https://techandpeople.github.io/downloads/Promoting_Family_Play_through_Asymmetric_Game_Design.pdf)); Mario Kart sets assists per player | Each pilot has their own level. Everyone flies the same course; the level changes ring size, height and time |
| Automatic difficulty didn't clearly improve play; people valued choosing ([Smeddinck et al.](https://www.cs.mcgill.ca/~jeromew/data/COMP766/CHI2016/p5595-smeddinck.pdf)) | Three plain choices, no hidden adjusting |
| "One more go" comes from fast restarts and a visible next target | Enter restarts at once; the next medal is always on screen; the best run flies as a ghost |

(From search summaries of these pages, not a full read of each.)

## Rules worth knowing

- **Fair rides:** in a game every craft gets the same speed (`fair` in `kit.ts`).
- **A course** is a seed plus a start, kept per place (last 4), with its best run.
  *New course* makes another.
- **The family board** ranks by medal, then score, so a gold on Little beats a silver on Ace.
- **The Kraken** picks the nearest open sea within 6 km, or comes up out of the ground.
  Tooting the unicorn near it makes it giggle and stop fighting. That's a secret.

## Tuning

`tests/games.test.ts` flies both games with an autopilot. A flawless one gets about
55-60 rings on Flyer and 40 on Ace; hands off, Little always finishes. In a browser:
`node scripts/games-check.mjs <outDir> [lat,lon] [rush|kraken] [level] [ride]`.

## Next ideas, best first

1. **Fire Patrol.** Scoop water from the real sea in the Pelican, drop it on hill fires as the live wind spreads them.
2. **Two on one keyboard.** One flies, one aims: a child on the Kraken's bulbs while a parent dodges.
3. **Storm Chaser.** Drop probes into live radar storm cells; only there when there's real weather.
4. **Golden Gate and friends.** Hand-made courses at landmarks (under the bridge, round Alcatraz, through the Grand Canyon), one a day for everyone.
5. **Animal rescue.** The chopper hovers over whales, seals and lost sheep; a fact card for each.
