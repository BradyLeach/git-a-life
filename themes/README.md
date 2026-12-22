# Theme development

Start with [Galaxy](galaxy/). The Git provider and playback build the logical world. The spatial engine positions its entities. The theme maps those placements and commit changes to artwork and animation, then supplies scene objects to the renderer.

## Try a change

1. In [Galaxy's configuration](galaxy/theme.json), edit `styles.low-poly.planets.docs.color` and refresh the viewer. Open a commit with a Markdown or text file to see the change.
2. To start a separate theme, run `cp -R themes/galaxy themes/example` from the project root. Give the copy its own `id`, `name`, and `seed` in `theme.json`. Use lowercase names with digits or hyphens for served `.mjs` and `.json` files and their directories.
3. In [public/viewer.mjs](../public/viewer.mjs), point the existing `createGalaxyTheme` import at `/themes/example/index.mjs`, then refresh the viewer.

## Where changes belong

| File | What to change |
| --- | --- |
| [theme.json](galaxy/theme.json) | Entity mappings, spacing and scales, animation timing, and style colors and camera defaults |
| [layout.mjs](galaxy/layout.mjs) | Placement strategies that yield parent-relative `[x, y, z]` offsets |
| [styles/](galaxy/styles/) | Geometry, materials, and environment artwork |
| [lifecycle.mjs](galaxy/lifecycle.mjs) and [activity.mjs](galaxy/activity.mjs) | Transitions and commit effects |
| [index.mjs](galaxy/index.mjs) | Theme factory, scene assembly, and mapping of positioned entities to objects |

Seed procedural choices with the theme seed and stable entity IDs. Keep appearance changes in the style. Keeping the same spatial rules preserves the layout across style changes.

## Theme factory contract

- Return `name`, `accent`, `legend`, and `animationSeconds` for the viewer. Return `spatial` options and a `strategies` map for the spatial engine. Each configured `spatial.placement` name selects a strategy that receives `{ entity, parent, spacing, scale, bounds }`.
- Return a `scene` with a Three.js `content` object. Optional `focus`, `backdrop`, `lighting`, `background`, and `cameraOptions` control framing and presentation. For picking and inspection, expose `selectable.objects()` and `selectable.get(id)`, and set each selectable object's `name` to its entity ID.
- Implement `update(entities, commit, animate)` to reconcile the current placements. Each entity has an `id`, `type`, `parentId`, `position`, and `scale` in world units. `scale` is the diameter used for placement checks. The commit, when supplied, includes `id`, `contributorId`, and `changes`. Snap to the requested state when `animate` is false and clear the scene's entities on `update([])`.
- Return `true` from `update()` to start animation. Implement `tick(elapsedSeconds)` and return `true` while it needs more frames. Clean up replaced objects and settle interrupted transitions. Release theme-owned geometries, materials, and textures in `dispose()`.

Validate with **Next commit**, a backward timeline jump, **Restart**, and **Latest**. Check that a moved entity keeps its identity, deleted entities disappear, and the same playback produces the same placements. Use `node bin/git-history.mjs --world .` and `node bin/git-history.mjs --layout .` to inspect the logical world and generic layout during debugging.
