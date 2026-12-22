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

Galaxy maps repositories to galaxies, directories to star systems, files to planets, and contributors to ships. The viewer honors the browser's reduced-motion preference.

## Inspect the data

Run these commands from the git-a-life checkout.

```sh
node bin/git-history.mjs /path/to/repository main          # One JSON event per commit
node bin/git-history.mjs --world /path/to/repository main  # Final logical world
node bin/git-history.mjs --layout /path/to/repository main # Final positions on the default grid
```

If Node cannot find `bin/viewer.mjs`, run it from the git-a-life checkout or use its absolute path. If the history fails to load, run the first command above with the same repository and revision to see Git's error in the terminal.

## Develop a theme

Start with the [theme development guide](themes/README.md) and the [Galaxy package](themes/galaxy/).
