# Split Release Build and Signing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The updater signing key is never present on a machine that runs npm or Cargo dependency code.

**Architecture:** `release.yml` becomes four jobs: `preflight` → `build` (4 targets, no secrets) → `sign` (updater key, no dependency code) → `publish` (write token, no key). Files pass between jobs as workflow artifacts. A small dependency-free Node module checks signatures and writes `latest.json`, replacing `tauri-action`.

**Tech Stack:** GitHub Actions, Node built-ins (`node:crypto`), `@tauri-apps/cli` 2.12.6, `gh`, Vitest.

**Spec:** the Design section below. **Prerequisite:** PR #57 is merged.

## Design

| Job | Runs on | Token | Secrets | Runs dependency code? |
|---|---|---|---|---|
| `preflight` | ubuntu | read | none | no |
| `build` | the 4 current targets | read | none | **yes** |
| `sign` | ubuntu | read | updater key, one step only | no |
| `publish` | ubuntu | **write** | none | no |

**What this protects:** a malicious dependency can no longer steal the updater key. Losing that key is the worst case, because installed copies trust it permanently and it cannot be rotated.

**What it does not protect:** a malicious dependency could still alter the app while it is being built, and `sign` would then sign the altered file. Pinned lockfiles and dependency review remain the defence there.

**Facts checked on 2026-12-26**
- `--no-sign` is unusable: it also skips the macOS ad-hoc signature that `CLAUDE.md` §9 requires. Without it, macOS reports the app as damaged.
- A build with a *throwaway* updater key succeeds (tested with the `.deb`). The mismatch with the committed `pubkey` is only a warning. The throwaway `.sig` files are discarded.
- `tauri signer sign --app-version X` signs a finished file afterwards, in the same format as a release build.
- About 10 lines of `node:crypto` verify real v1.1.3 signatures and reject one made with the wrong key.
- v1.1.3 went public at 13:10:20, but `latest.json` arrived at 13:15:09. For those five minutes update checks had no manifest. Publishing once, at the end, fixes this too.

## Global Constraints

- Every action is pinned to a full commit SHA with a version comment. New ones: `actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02 # v4.6.2`, `actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093 # v4.3.0`.
- Top level stays `permissions: {}`. No build caches. No new npm or Cargo dependencies.
- `scripts/release/` imports only `node:` built-ins.
- Release asset names and all 12 `latest.json` platform keys stay exactly as in v1.1.3. Installed copies depend on them.
- Do not change `plugins.updater.pubkey` or the updater endpoint.
- Nothing is published unless the event is a `v*` tag push.

## Review Focus

1. One target's installer is missing: stop before signing; never publish a partial release.
2. The signing key does not match the committed `pubkey`: stop. Tauri only warns, and the release could never be installed as an update.
3. The tag does not match the app version: stop in `preflight`, before any build.
4. A file changes between `build` and `sign`, or `sign` and `publish`: a checksum mismatch stops the run.
5. The workflow is re-run for a tag that is already published: refuse; never overwrite assets people have downloaded.

---

### Task 1: Release helper module

**Files:**
- Create: `scripts/release/updater.mjs`, `scripts/release/cli.mjs`
- Test: `tests/release.test.ts` (start with `// @vitest-environment node`)
- Create: `tests/fixtures/release/latest-v1.1.3.json` (from `gh release download v1.1.3 -p latest.json`)

**Interfaces (produces), in `updater.mjs`:**
- `releaseAssets(version: string): { signed: string[], unsigned: string[] }`
- `buildManifest({ version, notes, pubDate, signatures }): object`, where `signatures` maps asset name to the `.sig` file's text
- `verifySignature({ bytes: Buffer, sig: string, pubkey: string }): { keyMatches: boolean, fileValid: boolean, commentValid: boolean, version: string | null }`
- `checkVersions({ tag, packageJson, tauriConf, cargoToml }): void`, throws on mismatch

**`cli.mjs` commands** (exit 1 with a `::error::` line on failure):
- `preflight <tag>`: `checkVersions`, plus a non-empty `pubkey`
- `collect <bundleDir> <outDir> <macArch|->`: copy only release assets, never `.sig` files. On macOS rename `Toril.app.tar.gz` to `Toril_<macArch>.app.tar.gz`. Write `SHA256SUMS-<target>`.
- `check-assets <dir> <version>`: exactly the expected assets are present and all checksums match
- `manifest <dir> <version> <notesFile> <pubkey>`: verify every signature, then write `latest.json` and `SHA256SUMS`

- [ ] **Step 1: Write the failing tests**

```ts
const V = "1.1.3";
it("lists the v1.1.3 assets", () => {
  expect(releaseAssets(V)).toEqual({
    signed: ["Toril-1.1.3-1.x86_64.rpm", "Toril_1.1.3_amd64.AppImage", "Toril_1.1.3_amd64.deb",
      "Toril_1.1.3_x64-setup.exe", "Toril_1.1.3_x64_en-US.msi",
      "Toril_aarch64.app.tar.gz", "Toril_x64.app.tar.gz"],
    unsigned: ["Toril_1.1.3_aarch64.dmg", "Toril_1.1.3_x64.dmg"],
  });
});
it("reproduces the published v1.1.3 manifest exactly", () => {
  // signatures: rebuilt from the fixture, keyed by the last path segment of each url
  expect(buildManifest({ version: V, notes: fixture.notes, pubDate: fixture.pub_date, signatures }))
    .toEqual(fixture);
});
it("throws naming the asset when a signature is missing", () => {
  const { "Toril_1.1.3_x64_en-US.msi": _, ...rest } = signatures;
  expect(() => buildManifest({ version: V, notes: "", pubDate: "", signatures: rest }))
    .toThrow("Toril_1.1.3_x64_en-US.msi");
});
```

Also test `verifySignature` with a key pair generated in the test by `node:crypto`: valid → all `true`; one byte changed → `fileValid: false`; another key → `keyMatches: false`; edited trusted comment → `commentValid: false`. Test `checkVersions`: `v1.1.3` with all three files at 1.1.3 passes; `v1.1.4` throws. Test the CLI in a temp directory: `check-assets` fails on a missing file, an unexpected file, and a checksum mismatch.

- [ ] **Step 2: Run** `pnpm vitest run tests/release.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement both files.** Platform key to asset:
  - `darwin-aarch64`, `darwin-aarch64-app` → aarch64 tar.gz; `darwin-x86_64`, `darwin-x86_64-app` → x64 tar.gz
  - `linux-x86_64`, `linux-x86_64-appimage` → AppImage; `linux-x86_64-deb`; `linux-x86_64-rpm`
  - `windows-x86_64`, `windows-x86_64-msi` → **msi**; `windows-x86_64-nsis` → setup.exe

  Signature format: base64-decode the `.sig` text to get four lines. Line 2 decodes to `"ED"` + 8-byte key id + 64-byte signature over the file's BLAKE2b-512 hash. Line 4 decodes to a signature over (those 64 bytes + the text after `trusted comment: `). The decoded pubkey's line 2 is `"Ed"` + key id + 32-byte Ed25519 key. Reject any algorithm other than `ED`.
- [ ] **Step 4: Run** the same command. Expected: PASS. Then check a real file: `verifySignature` on the published v1.1.3 `.deb` returns all `true` and version `1.1.3`.
- [ ] **Step 5: Commit** `feat(release): add signature verification and manifest helpers`

---

### Task 2: Split `release.yml`

**Files:**
- Modify: `.github/workflows/release.yml`
- Create: `.github/release-body.md` (the current `releaseBody` text, unchanged)

**Interfaces:** consumes the four `cli.mjs` commands from Task 1.

- [ ] **Step 1: Triggers.** Keep `push: tags: ["v*"]`. Add `pull_request` with `paths: [.github/workflows/release.yml, scripts/release/**]`, and `workflow_dispatch`. The last two are **rehearsals**: a test key signs, and `publish` is skipped. Every later edit to this workflow is then tested before a release depends on it.
- [ ] **Step 2: `preflight`.** On a tag, use `${GITHUB_REF_NAME}`; otherwise `v` + the version in `package.json`. Run `cli.mjs preflight`. Output `version`.
- [ ] **Step 3: `build`.** Keep the matrix (`fail-fast: false`) and the existing setup steps. Replace `tauri-action` with:
  1. `pnpm tauri signer generate --ci -p throwaway -w "$RUNNER_TEMP/throwaway.key"`
  2. `pnpm tauri build <matrix args> $SIGNING_CONFIG`, with that key and password in the step's env
  3. macOS only: extract the `.app.tar.gz` and run `codesign --verify --deep --strict Toril.app`
  4. `cli.mjs collect`, then upload as `unsigned-<target>`, with `if-no-files-found: error` and `retention-days: 7`

  Keep the dormant Azure steps here: Authenticode must happen while the installer is being assembled.
- [ ] **Step 4: `sign`** (needs all of `build`). Set `environment: ${{ github.event_name == 'push' && 'release' || '' }}`. Steps: checkout; set up pnpm and Node; `pnpm install --frozen-lockfile --ignore-scripts` (downloads the Tauri CLI without running package scripts); download `unsigned-*` merged into one folder; `cli.mjs check-assets`; sign; `cli.mjs manifest`; upload `signed`.
  - Only the signing step gets the key. It loops over `releaseAssets(version).signed` and runs `node_modules/.bin/tauri signer sign --app-version "$VERSION" "$file"`.
  - Rehearsals generate a test key and pass its public half to `manifest`. Tags always pass the `pubkey` from `tauri.conf.json`.
  - Fail with the existing "TAURI_SIGNING_PRIVATE_KEY is not set" message if the key is empty on a tag.
- [ ] **Step 5: `publish`** (needs `sign`), with `if: github.event_name == 'push'` and `permissions: contents: write`. No checkout. Download `signed`; run `sha256sum --check SHA256SUMS`; stop if `gh release view "$TAG"` finds a published release; then one `gh release create "$TAG" --verify-tag --title "Toril $TAG" --notes-file ...` with all 17 assets, adding `--prerelease` when the tag contains `-`. `gh` keeps the release a draft until every upload finishes.
- [ ] **Step 6: Rehearse.** Open the PR. Expected: `preflight`, 4 × `build` and `sign` pass; `publish` is skipped; the `signed` artifact holds the 17 v1.1.3 asset names plus `SHA256SUMS`.
- [ ] **Step 7: Prove the failures.** On a throwaway branch, one rehearsal each: delete the `.msi` before upload → `check-assets` fails; pass the real `pubkey` against the test key → `manifest` fails. Delete the branch.
- [ ] **Step 8: Commit** `feat(ci): sign releases in a job that runs no dependency code`

---

### Task 3: Documentation

**Files:** Modify `docs/RELEASE-SIGNING.md`, `CLAUDE.md` (§0 key location, §5 two-signatures note, §9 release flow and `tauri-action` mention)

- [ ] **Step 1:** In `RELEASE-SIGNING.md`, describe the four jobs, the rehearsal, and the key's new home (environment `release`). Add the rule: *never add a step to `sign` that runs project or dependency code.*
- [ ] **Step 2:** Note that Azure credentials, once added, will sit in `build` beside dependency code. That needs its own decision before Windows signing is switched on.
- [ ] **Step 3:** Run `git grep -n tauri-action`. Expected: only `CHANGELOG.md` and files under `docs/superpowers/`.
- [ ] **Step 4: Commit** `docs: describe the split release workflow`

---

### Task 4: Move the key (repository owner, by hand)

GitHub never reveals a stored secret, so this needs your own copy of the key file and its password.

- [ ] **Step 1: Confirm you have the backup** of the private key and its password. If you do not, stop here and leave the existing secrets alone.
- [ ] **Step 2:** Settings → Environments → New environment `release`. Limit deployments to tags matching `v*`. Add yourself as a required reviewer, and leave "Prevent self-review" off.
- [ ] **Step 3:** Add `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` to that environment.
- [ ] **Step 4:** Merge the PR and cut the next normal release. Approve the `sign` job when asked.
- [ ] **Step 5:** Confirm an installed v1.1.3 finds, installs and restarts into the new version.
- [ ] **Step 6:** Only then delete the two repository-level secrets. Until that step, any workflow in the repository can still read the key.

**If the first release fails:** nothing is public until `publish` finishes. Revert the PR, delete the tag and tag again; the repository-level secrets still work with the old workflow.
