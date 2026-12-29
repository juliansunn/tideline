# Build a game

A game is a React component that gets the world on loan. It can fly the craft, put
things in the air and run code every frame. When the player leaves, or the game
breaks, the world goes back to how it was.

## Start from the example

1. Run `npm run dev` and open <http://localhost:3000/explore/36.95,-122.03?debug>.
   With `?debug`, **★ Play** also shows **Balloons**, the example.
2. Copy `src/games/example/` to `src/games/your-game/`. It has three files:
   - `index.ts`: the menu entry
   - `balloons.ts`: the rules, without React, so tests can play them
   - `BalloonsView.tsx`: the screens
3. In your `index.ts`, change the `id`, name, icon and colours, and rename the export.
4. Add it to `GAMES` in `src/games/index.ts`.

It's in the menu. Its code is only downloaded when someone picks it.

## What you get

Your component gets `world` and `onExit` (back to the menu).

| `world.` | Does |
| --- | --- |
| `fly({ craft, easy, fair, at })` | Takes off. `easy` steers itself towards `plane.easy.aim` and can't crash; `fair` gives every ride the same speed |
| `plane` | The craft: `where()`, `surface(x, z)` for the ground or sea under a point, `solids` for buildings and trees, `boost`, `onCrash` |
| `add(object)` | Puts a Three.js object in the world. Returns how to remove it early |
| `onFrame(fn)` | Runs `fn(dt)` every frame, after the craft moves. Returns how to stop it |
| `glow(colour)`, `matte(colour)` | Materials that suit the world's light and haze |
| `here()` | Where the camera looks: `lon`, `lat`, `heading` |
| `toLocal(lon, lat)`, `toLonLat(x, z)` | Between places and metres |
| `weather({ cloud, rainMm, windMs, visKm })` | Changes the weather |
| `save(value)`, `load()` | Remembers something on this device |
| `engine` | Everything else. It can change without notice, so use the rest first |

`<Steer plane={world.plane} />` adds steering by finger or mouse. Arrow keys and
W A S D work without it. `Chimes` (`src/lib/chimes.ts`) makes sounds without any files.

## Things that catch people out

- **Keep places in lon and lat.** x and z are metres in the part of the world that's
  loaded, and they change when it re-centres under a long flight. Convert each frame,
  as the example does.
- **North is -z, and heading 0 is north.** Ahead of the craft is
  `x - sin(heading)`, `z - cos(heading)`.
- **y is the height as drawn**, with any vertical exaggeration. `surface(x, z).h` is
  in the same units.
- **Use `glow`, `matte` or your own shader.** The world has no Three.js lights, so
  standard lit materials come out black.
- **Don't set React state every frame.** The example updates the score ten times a second.
- **Make sounds from a tap or click first**, or the browser keeps them silent.

## Cleaning up

What you do through `world` is undone for you, and so are changes to the craft, the
time and the weather. Clean up your own timers, sounds and listeners in effects as usual.

If `onFrame` or your component throws, the player sees that the game stopped and can
go back to the menu. The error is in the browser console.

## Testing

`tests/gamePlugins.test.ts` plays the example without a browser, on a made-up
landscape. Copy it for yours. For how it looks, play it: try a hilly place, a city and
the sea, and a phone-sized window.

## Not covered yet

- Medals, stickers and the family board belong to Sky Rush and Kraken!; use `save`
  for your own scores.
- Layers, rides and data sources don't have an interface like this.
- Games are part of the app's code, reviewed like any other change. There's no loading
  one from a link, because it could do anything the page can.
