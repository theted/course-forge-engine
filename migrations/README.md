# Engine migrations

`forge sync` runs these when it moves a course to a newer engine. A migration changes the course
itself (its course.yaml, sheets or questions), never the engine copy, which sync replaces whole.

Name each file `NNN-what-it-does.mjs`, numbered in order, and export:

```js
export const engine = '0.3.0';          // the first engine VERSION that needs this change
export const summary = 'One line for the sync report';
export async function migrate(courseRoot) { /* edit files; return a list of what changed */ }
```

Sync runs, in number order, every migration whose `engine` is newer than the course's old
`engine/VERSION` and not newer than the new one. A migration must be safe to run twice.
