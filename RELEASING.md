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
   request and merge it once CI passes.
2. Tag the merge commit on `main` and push the tag:

   ```sh
   git checkout main && git pull
   git tag vx.y.z
   git push origin vx.y.z
   ```

3. The Release workflow checks that the tag matches `package.json`, runs the
   checks again, publishes to npm with provenance, and creates the GitHub
   release with the notes from `CHANGELOG.md`.

## npm access (once)

The first version has to be published by hand, since npm only lets you set
up publishing for a package that exists: run `npm login` and `npm publish
--access public` from a clean checkout of the tagged commit (after
`npm ci && npm run build`), then create the GitHub release for that tag.

After that, on npmjs.com open the package's **Settings > Trusted publishing**
and add GitHub Actions with owner `TheTeeDot`, repository
`homebridge-devireg` and workflow `release.yml`. The workflow then publishes
without a stored token. (Alternatively, store an npm automation token as the
`NPM_TOKEN` repository secret.)
