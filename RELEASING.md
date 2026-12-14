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

   Or, in the browser: **Releases > Draft a new release**, type `vx.y.z` as
   a new tag on `main`, title it `vx.y.z` and publish it. The workflow fills
   in the notes.

3. The Release workflow checks that the tag matches `package.json`, runs the
   checks again, stages the package on npm with provenance, and creates the
   GitHub release with the notes from `CHANGELOG.md`.
4. Approve the staged version on npmjs.com (the package's **Staged
   Packages** tab, or `npm stage list` and `npm stage approve <id>`). It goes
   live on npm only then.

If the workflow fails, fix it on `main`, then move the tag to the fixed
commit and push it again (a re-run would use the workflow as it was at the
old commit):

```sh
git tag -d vx.y.z && git push origin :refs/tags/vx.y.z
git checkout main && git pull && git tag vx.y.z && git push origin vx.y.z
```

In the browser: delete the release (**Releases**, open it, **Delete**), then
the tag (**Tags**, the tag's menu, **Delete tag**), and publish the release
again as in step 2.

## npm access (once)

On npmjs.com open the package's **Settings > Trusted publishing** and add
GitHub Actions with owner `TheTeeDot`, repository `homebridge-devireg` and
workflow `release.yml` (all case-sensitive). Keep its default of allowing
staged publishes only: each release then waits for your approval with 2FA,
and is published as GitHub Actions rather than your account. A new trusted
publisher must be used within 2 days or it expires.
