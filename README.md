# Gen III Studio

A desktop editor for Pokémon Emerald and pokeemerald-expansion projects. It works with user-provided input files. ROMs, game media, and sample source checkouts are supplied separately.

- **File → Open ROM** opens a Pokémon Emerald US revision 0 image. The app previews edits before applying them in memory. Use **Save As** to write a separate image.
- **File → Open Project** opens a pokeemerald-expansion source checkout. The project format profile was measured against Expansion 1.17.1. Apply writes the reviewed source changes to disk. Use Git for durable project history and **Build** or **Build & Play** to test them.
- Maps, catalog editors, graphics, scripts, and audio share the same desktop shell. Availability depends on the open document and the data Studio can verify.

## Develop

Use a supported Node.js version that satisfies Vite's requirements (Node 22.12 or newer on the 22.x line) and npm.

```sh
npm ci
npm run dev
npm test
npm run typecheck
npm run test:desktop
```

The tests run with synthetic data by default. Tests that require an Emerald image can be enabled locally with `GEN3_EMERALD_ROM`. Use a disposable copy for edit or build experiments.

The React renderer calls a typed preload bridge. Electron main owns document sessions, validation, writes, and build processes. The `packages/` directory contains the game-format readers, planners, and shared editor contracts.

## Build a desktop package

```sh
npm run build:unpack
```

The unpacked app is written to `dist/`. The package includes the compiled app, its icon and notices, and production dependencies. Review the resulting app archive before distributing installers.

Pokémon and Game Boy Advance are used here to identify supported formats. Gen III Studio is an independent tool. See [third-party notices](THIRD_PARTY_NOTICES.md) for bundled source attributions.

## Optional material paint catalog

A source checkout can opt into the material solver with a `gen3-studio.paint-catalogs.json` file in its root. Each key is a primary tileset symbol and its value is an array of 512 catalog entries, indexed by metatile ID. Each entry describes the metatile's material, shape, border and placement rules. See [the catalog schema](packages/contracts/src/index.ts) for the field names. Studio learns placement from the project's other layouts using that tileset. Projects without a catalog use the regular map brushes.
