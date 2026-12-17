# Engine migrations

`forge sync` runs these when it moves a course to a newer engine. A migration changes the course
itself (its course.yaml, sheets, checkers or questions). The engine is a package the course
installs, so a migration never edits the engine.

Name each file `NNN-what-it-does.mjs`, numbered in order, and export:

```js
export const engine = '0.4.0';          // the first engine version that needs this change
export const summary = 'One line for the sync report';
export const migrate = async courseRoot => { /* edit files; return a list of what changed */ };
```

Sync reads the course's old engine version from its package-lock.json, installs the new one, then
runs, in number order, every migration whose `engine` is newer than the old version and not newer
than the new one. A migration must be safe to run twice.

The move from a copied `engine/` folder to this package (0.2 to 0.3) is done by `forge sync`
itself, not by a migration here, because a course on 0.2 doesn't have the package yet.
