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
| [composition.mjs](galaxy/composition.mjs) | Packing system and cluster footprints and placing regions on spiral arms |
| [styles/](galaxy/styles/) | Geometry, materials, and environment artwork |
| [lifecycle.mjs](galaxy/lifecycle.mjs) and [activity.mjs](galaxy/activity.mjs) | Transitions and commit effects |
| [index.mjs](galaxy/index.mjs) | Theme factory, scene assembly, and mapping of positioned entities to objects |

Seed procedural choices with the theme seed and stable entity IDs. Keep appearance changes in the style. Keeping the same spatial rules preserves the layout across style changes.

The [classification policy](../config/classification.json) is shared across themes. Galaxy maps `fileTier` and `directoryClass` through `styles.low-poly.fileTiers` and `styles.low-poly.directoryClasses`. It reuses the star palette for equal `domainId` values. Add entries to your style for custom IDs. The directory path and `parentId` remain the source of the actual hierarchy.

## Tune Galaxy spacing

Edit `composition` in [theme.json](galaxy/theme.json) and refresh. The viewer chooses one spiral region per domain. A directory inherits the nearest ancestor's domain when it has no domain override. Without an override, the top-level directory forms the region. `roles` maps directory classes to region, cluster, and system roles while Git parent links stay intact.

| Setting | Effect |
| --- | --- |
| `orbitSpacing` | Distance between planetary orbit bands |
| `systemGap`, `clusterGap`, `regionGap` | Minimum edge-to-edge gaps between occupied footprints |
| `armCount`, `armPitch` | Number of arms and radial distance gained per full turn |
| `armStep`, `coreRadius` | Radial distance between candidate slots and minimum starting radius |
| `armWidth`, `verticalSpread` | Sideways spread of region centers and total vertical spread shared by regions and clusters along the arms |
| `systemThickness` | Vertical spread of star systems within each cluster |
| `maxOrbitInclination` | Maximum tilt in degrees for a system's orbital plane |
| `clusterAspect`, `regionAspect` | Stretch of clusters and regions along the local spiral direction |

Set `verticalSpread`, `systemThickness`, or `maxOrbitInclination` to `0` to flatten that layer. Heights and inclinations follow stable entity IDs and the Galaxy seed. Placement reserves overhead gaps before adding height and tilt.

## Theme factory contract

- Return `name`, `accent`, `legend`, and `animationSeconds` for the viewer. Return `spatial` options and a `strategies` map for the spatial engine. Each configured `spatial.placement` name selects a strategy that receives `{ entity, parent, spacing, scale, bounds }`.
- A theme can expose `createLayout()` for more than one placement pass. It returns an `update(classifiedEntities)` method that emits placements for the original entity IDs. Galaxy uses independent spatial engines inside each placement layer.
- Return a `scene` with a Three.js `content` object. Optional `focus`, `backdrop`, `lighting`, `background`, and `cameraOptions` control framing and presentation. For picking and inspection, expose `selectable.objects()` and `selectable.get(id)`, and set each selectable object's `name` to its entity ID.
- Implement `update(entities, commit, animate)` to reconcile the current placements. Each entity has an `id`, `type`, `parentId`, `position`, and `scale` in world units. Use `scale` as the visual diameter so it matches placement checks. Files include `fileTier` and may have `sizeBytes`. Directories include `depth`, `directoryClass`, and an optional `domainId`. An optional `describe(entity)` supplies the inspector's representation label. The commit, when supplied, includes `id`, `contributorId`, and `changes`. Snap to the requested state when `animate` is false and clear the scene's entities on `update([])`.
- Return `true` from `update()` to start animation. Implement `tick(elapsedSeconds)` and return `true` while it needs more frames. Clean up replaced objects and settle interrupted transitions. Release theme-owned geometries, materials, and textures in `dispose()`.

Validate with **Next commit**, a backward timeline jump, **Restart**, and **Latest**. Check that a moved entity keeps its identity, deleted entities disappear, and the same playback produces the same placements. Use `node bin/git-history.mjs --world .` and `node bin/git-history.mjs --layout .` to inspect the logical world and generic layout during debugging.
