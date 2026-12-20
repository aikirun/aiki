# Writing the changelog

How a release's section in `CHANGELOG.md` is written, by people and by agents. Its reader uses Aiki and is about to upgrade. It should tell them what changes for them and what they have to do, and nothing else.

## Start from the diff

Commit messages alone are misleading. A feature may be added and then removed, or renamed several times. What goes in is the difference between the last release and `HEAD`: the APIs that are new, renamed or gone, and the behavior that changed.

Read the full commit messages as well. A commit message is its pull request's description, and it holds what a diff can't show, such as the order to upgrade the server and the workers in. The diff still decides what changed.

## What goes in

A changelog is not an inventory of merged pull requests or commits. Include a change when it changes what a user gets: what their runs, code or config do, or what they see in normal use. Leave it out when the outcome is the same and only the reporting or the internals changed.

| In | Out |
|---|---|
| A config that used to start is now refused | A failure that already showed its error now logs it neatly |
| A run that used to hang now fails or retries | Docs added or corrected, unless the user asks |
| Log files lose stray color codes | Migrations edited, files moved, types inferred |

Leave out endpoints and `@aikirun/endpoint`, even when a commit message names them. They are not officially supported until the server side ships.

Along with the draft, list what was left out and why, so the user can put any of it back.

## How to write an entry

- A bold line says what changed. One or two sentences follow, with what the reader now sees. Add the old behavior only when the entry makes no sense without it.
- How the change works, its edge cases and tables of rules stay in the pull request.
- Don't say who found a problem or how. Leave out testers, reviewers and reports, and state the change itself.
- Don't add advice about a neighboring feature. "The server never used `handler.cache`" is enough, without a sentence on where to pass a cache instead.
- When the reader has to change their code and the sentence can't show how, add a short before and after.

## Sections

In this order, leaving out the empty ones:

| Section | What it holds |
|---|---|
| Upgrading | The order to upgrade the server and the workers in, when a change needs one. It goes first, because a wrong order breaks running workers |
| Breaking Changes | What stops working until the reader changes their code or config |
| Deprecations | What still works in this release but will be removed, and what to use instead |
| New Features | What the last release didn't have |
| Web UI | Changes to the dashboard |
| Improvements | Existing features that work better |
| Bug Fixes | What was broken and now works |
| Documentation | Only when the user asks for it |

A renamed option whose old name still works is a deprecation, even when its pull request lists it under "Breaking changes".

Refusing something that was never supported is not a breaking change, even if it happened to work before. Something is supported when it was documented or designed to be accepted. Put a new refusal like that under Improvements.

## Format

The user confirms the version number. A short paragraph with the main changes comes before the first section.

````markdown
## 0.46.0

Payloads can be encrypted with `encryption()`. Workflows take events with `receive()`.

### Deprecations

- **`run.events.<name>.wait()` is now `receive()`, and `receivedAt` is now `sentAt`.** The value was always the time the event was sent.

  ```typescript
  // Before
  const { data, receivedAt } = await run.events.payment.wait();

  // After
  const { data, sentAt } = await run.events.payment.receive();
  ```

### Bug Fixes

- **A child workflow handle shows the current run after `refresh()`.** Its `run` stayed as it was when the child was created.
````
