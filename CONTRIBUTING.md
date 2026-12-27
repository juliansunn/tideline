# Contributing

Bug reports, ideas and pull requests are welcome. For anything big, open an
issue first so we can agree on the shape before you spend time on it.

## Setup

Node 24 (22.18 or later works too). No API keys or `.env` file.

```
npm install
npm run dev        # http://localhost:3000
```

## Before a pull request

```
npm run typecheck
npm test
npm run build
```

CI runs these three. If you changed how the world looks or performs, also run
`npm run check`: it opens a few places in real Chrome on your GPU, and fails on
page errors, blank screens or under 30 fps. Add before and after screenshots.

## Finding your way

The README has the layout and how the simulation works. Then:

- `src/sim/engine.ts` holds the state, clocks and frame loop; `scene.ts` draws it.
- `src/sim/games/` holds the games' rules, and [docs/games.md](docs/games.md) what
  we learned making them. To add one, see [docs/build-a-game.md](docs/build-a-game.md).
- `src/data/` has one adapter per data source.
- `docs/` holds design notes. Some are plans, not descriptions of what's built.

## Things to keep

- **Works without keys.** Anyone should be able to clone it and run it.
- **Be gentle with free services.** Cache, limit your rate, and stop when the tab is hidden.
- **Check the licence before adding data or models.** Then list it in
  `DATA_LICENSES.md` and `app/credits/page.tsx`. Only add models you made, or
  whose licence allows redistribution.
- **Honest numbers.** If something is estimated or exaggerated, the interface says so.

By contributing you agree that your work is under the [MIT licence](LICENSE).
