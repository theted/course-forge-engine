# course-forge engine

The study app, drill harness and course CLI that every course-forge study course runs on. Courses
install it from this repo by version tag; the forge (`~/Playground/studying`: the course-forge
skill, the course template and `bin/forge`) makes and updates the courses.

## How a course uses it

A course's `package.json` pins a tag:

```json
{ "dependencies": { "course-forge-engine": "git+https://github.com/theted/course-forge-engine.git#v0.3.0" } }
```

`npm ci` in the course installs it (this repo is private, so Git needs access to it: `gh auth login`
is enough). Then:
- `bin/course` runs `node_modules/course-forge-engine/cli.mjs`;
- JavaScript checkers import `course-forge-engine/assert` (and `course-forge-engine/claude` for
  claude-api drills); bash checkers get `$COURSE_LIB/check.sh` from the harness;
- `package-lock.json` pins the exact commit, so every machine and CI run the same engine.

## Working on the engine

```bash
npm ci
npm test               # the unit tests
npm run demo           # the demo course's audit and selftest, against this checkout
npm run demo:study     # the demo course's study app, served from this checkout
```

CI (`.github/workflows/engine.yml`) runs the tests and the demo on every push.

To see a change in a real course while you work, link this checkout into it from the forge:
`bin/forge dev <course-dir>` (and `bin/forge dev <course-dir> --off` to go back to its pinned tag).
The course's app and checkers then run this checkout's code; restart `bin/course study` to pick
up changes.

`examples/demo-course/` is the test fixture: one drill of each checker language, a twin, a drills
mock, a question bank with a questions mock, and an extras module. Keep it passing.

## Releasing

1. Bump `version` in `package.json` (semver: a change courses must adapt to is a minor bump while
   we're on 0.x), and add a migration in `migrations/` if courses need editing.
2. Commit, then tag and push: `git tag v0.3.1 && git push && git push --tags`.
3. In the forge: `bin/forge status` shows which courses are behind; `bin/forge sync <course-dir>`
   moves one to the newest tag, runs the migrations, then its audit and selftest.

## Layout

| Path | What |
| - | - |
| `cli.mjs` | `bin/course`: progress, setup, check, selftest, audit, study, quiz, mock, reviews |
| `lib/` | course.yaml loading, the harness, checker helpers (`assert.mjs`, `check.sh`, `claude.mjs`), audit, selftest, progress, quizzes and mocks |
| `study/` | the local study app (server, views, catalog of the course's own Git index) |
| `migrations/` | course edits that `forge sync` runs between engine versions |
| `examples/demo-course/` | the demo course (not installed into courses) |
| `test/` | the unit tests (not installed) |
