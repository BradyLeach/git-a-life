
<img width="153" height="102" alt="gitalife-badge" src="https://github.com/user-attachments/assets/5e737f05-eff5-44e4-bf48-2606cd461cfa" />

# git-a-life
Bring your Git history to life. An open-source visualisation engine that transforms commits into evolving, procedurally generated worlds.

## Install and run

Install Git, npm, and a recent version of Node.js. The viewer has been tested with Node.js 20.20 and requires a browser with WebGL 2. [Three.js renderer documentation](https://threejs.org/docs/pages/WebGLRenderer.html)

Run these commands from the git-a-life checkout, the directory containing `package.json` and `bin/viewer.mjs`.

```sh
npm ci
node bin/viewer.mjs .
```

Open [http://127.0.0.1:4173](http://127.0.0.1:4173) and press **Play**. The example replays git-a-life itself. To use another repository, pass the path to a Git checkout on the machine running the viewer. Use the checkout folder and an optional branch, tag, or commit. The default revision is `HEAD`.

```sh
node bin/viewer.mjs '/path/to/my repository' main
```

The viewer streams committed history along the first-parent chain. A merge appears as one step with its net changes. Git paths must be UTF-8. Three.js is served locally after installation.

### Access from another device

On the dev server, set `GIT_A_LIFE_HOST` to its reachable private IP. Use absolute paths to run the command from any directory. Replace the example IP and paths with yours.

```sh
GIT_A_LIFE_HOST=192.168.1.10 node /path/to/git-a-life/bin/viewer.mjs /path/to/repository
```

Open `http://192.168.1.10:4173` on the other device. Set `GIT_A_LIFE_PORT` to change the port. Use a trusted private network since clients that reach the viewer can read the selected repository's history.

## Controls

- **Play**, **Next commit**, and the speed control replay history. The timeline jumps to a commit.
- **Date range** filters commits by inclusive UTC dates. Earlier changes still build the world. **Restart** returns to the range start, and **Latest** clears the range and frames the revision tip.
- Drag to orbit, right-drag to pan, and scroll to zoom. Click or tap an entity to inspect it, then choose **Focus selection**. **Fit view** frames the full scene, and **Fullscreen** expands it when supported.
- **Follow contributor** looks forward from behind and above the current author’s ship, keeping it low and centred in the view. Manual camera movement, focus, and map navigation return to free exploration. Open **Minimap** to see the full layout and live activity. Choose a marker to focus it or empty space to recenter. With the map focused, arrow keys move the map cursor and Enter navigates.

Galaxy maps repositories to galaxies, directories to star systems, files to planets, and contributors to ships. The viewer honors the browser's reduced-motion preference.

Append `?theme=metropolis` to open Metropolis. Directory anchors branch from their Git parents through highways, arterial roads, and local streets. Files occupy street-front lots sized at construction, grow taller in place, and connect to the road by footpath. Growth fills available frontage on both sides before extending a street. Select a building or a directory anchor to inspect it. Tune hierarchy spacing, setbacks, and road widths in [Metropolis's theme configuration](themes/metropolis/theme.json).

## Configure classification

The [default rules](config/classification.json) classify files by committed blob size and directories by depth and descendant count. Galaxy uses file tiers for asteroids and planets, directory classes for regions, clusters, and star systems, and directory magnitude tiers for star size and brightness. Click an entity to inspect its tier.

Set `GIT_A_LIFE_CLASSIFICATION` to a JSON file on the server to override either set of rules. Omitted settings use the defaults. For example, this file classifies application source directories and their descendants as part of the `services` domain.

```json
{
  "directories": {
    "overrides": [
      { "pattern": "apps/*/src/**", "classId": "nested", "domainId": "services" }
    ]
  }
}
```

```sh
GIT_A_LIFE_CLASSIFICATION=/path/to/rules.json node bin/viewer.mjs /path/to/repository
```

- File tiers have inclusive `minBytes` thresholds and a `diameter` in world units. Start at zero, list thresholds in increasing order, and set `unknownTier` to a configured tier. Missing sizes and non-regular files use that tier. A zero-byte file uses the zero-byte threshold.
- Directory depth bands start at 1. A literal `prefix` matches a directory and its descendants on path-segment boundaries. A `pattern` matches the full repository-relative path, with `*` and `?` inside a segment and `**` matching zero or more segments. Overrides with more non-`**` segments win, then those with more literal segments. Ties use the first listed rule.
- `directories.magnitudes` uses inclusive `minDescendants` thresholds starting at zero. Count every tracked descendant file and directory once, at any depth. Galaxy maps tier IDs to `spatial.directoryDiameters` and `styles.low-poly.stars.magnitudeBrightness` in its theme configuration.

## Tune Galaxy spacing

Edit `composition` in [Galaxy's configuration](themes/galaxy/theme.json) and refresh. `systemGap`, `clusterGap`, and `regionGap` set the minimum empty space between occupied areas in world units. Use the [spacing guide](themes/README.md#tune-galaxy-spacing) to adjust orbit density and the shape of the spiral.

## Inspect the data

Run these commands from the git-a-life checkout.

```sh
node bin/git-history.mjs /path/to/repository main          # One JSON event per commit
node bin/git-history.mjs --world /path/to/repository main  # Final logical world
node bin/git-history.mjs --layout /path/to/repository main # Final positions on the default grid
```

`--world` includes recorded file sizes. `--layout` includes file tiers and directory classifications and accepts the same `GIT_A_LIFE_CLASSIFICATION` override.

If Node cannot find `bin/viewer.mjs`, run it from the git-a-life checkout or use its absolute path. If the history fails to load, run the first command above with the same repository and revision to see Git's error in the terminal.

## Develop a theme

Start with the [theme development guide](themes/README.md) and the [Galaxy package](themes/galaxy/).
