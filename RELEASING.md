# Releasing

Releases are cut from `main`, which only changes through pull requests that
pass CI (Node 22, 24 and 26: typecheck, tests, build, and a check that the
committed `dist/` is current).

## Versions

[Semantic Versioning](https://semver.org/): a patch release for fixes, a minor
release for new features and options, a major release when a setting or
accessory changes in a way users must act on (for example accessories that
have to be added to Home again). A version with a suffix, like `1.2.0-beta.1`,
is published to npm under the `beta` tag and marked as a pre-release on GitHub.

## Steps

1. On a branch, move the entries under `## [Unreleased]` in `CHANGELOG.md` to
   a new `## [x.y.z] - YYYY-MM-DD` section, update the compare links at the
   bottom, and run `npm version x.y.z --no-git-tag-version`. Open a pull
   request. The changelog section is the draft of the release notes.
2. Merge it once CI passes. That is the release: the Release workflow sees a
   version npm does not have, runs the checks again, publishes it to npm with
   provenance, then creates the `vx.y.z` tag and the GitHub release with the
   notes from `CHANGELOG.md`. The checks run in a job without the npm token;
   the job that publishes installs nothing and runs no package scripts, so a
   compromised dev dependency can't publish. It publishes the committed
   `dist/`, which the checks compare with a fresh build.

Nothing is published while the version in `package.json` is already on npm,
so other pull requests can be merged at any time.

If the workflow fails, nothing needs undoing. When the cause is outside the
repository (npm was down, or its settings were wrong), re-run the failed jobs
from the **Actions** tab. When it is in the code, merge a fix to `main` and
start the workflow with **Actions > Release > Run workflow**. If npm has the
version but the GitHub release is missing, re-run only the failed job.

## npm access (once)

On npmjs.com open the package's **Settings > Trusted publishing** and add
GitHub Actions with owner `TheTeeDot`, repository `homebridge-devireg` and
workflow `release.yml` (all case-sensitive), and allow it to run
`npm publish`, not only staged publishes. There is no npm token to store.
A new trusted publisher must be used within 2 days or it expires.
