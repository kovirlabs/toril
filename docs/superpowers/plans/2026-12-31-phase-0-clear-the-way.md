# Phase 0: Clear the Way Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close the two file-damage bugs the spec found, and land the outstanding work, before the engine refactor starts.

**Architecture:** Four independent branches and pull requests, merged in this order: Task 4, 1, 2, 3. No new crate and no new abstraction: `docstore` is Phase 1. Fixes go into the one function each path already shares (`fsatomic::atomic_write`, `openPath`).

**Tech Stack:** Rust (std only in `fsatomic`), TypeScript strict, Milkdown 7.21.1, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-31-shared-engine-and-surfaces-design.md`, §2 and §5 Phase 0.

## Global Constraints

- `CLAUDE.md` §3 (data safety) outranks everything here.
- `fsatomic` stays dependency-free (std only).
- One branch and one pull request per task. Conventional commits.
- Done means (§10): `pnpm test`, `pnpm typecheck`, `pnpm build`, the crate tests, `cargo fmt --all --check` and `cargo clippy --workspace --all-targets` are clean; `CLAUDE.md`, `ROADMAP.md` and `CHANGELOG.md` are updated in the same pull request; window-only checks go in `docs/ON-DEVICE-VERIFICATION.md`; the pull request lists what was not verified.
- Never use `npx tsc`. It resolves to an unrelated package that checks nothing.

## Fact check of spec §2 (2026-12-31, `main` at `5bf8dad`)

| Claim | Result |
|---|---|
| Ten crates with no Tauri dependency | Holds. All pass |
| `main.ts` about 2,200 lines; four UI classes take `Editor` | Holds (2,224) |
| Unknown extensions become Markdown; YAML is damaged | Holds. Reproduced: indentation lost, `- 80` became `\- 80` |
| `atomic_write` drops modes and replaces symlinks | Holds. `0600` and `0755` both became `0664` on this machine (its umask is 002; the spec saw `0644`) |
| Gap between `merge_external` and `save_file` | Holds |
| One bundle, about 1 MB | Holds (996 kB, from the existing `dist/`) |
| `feat/vault-search` 1 ahead, 53 behind, three conflicts | Holds, in exactly the three files named |
| Nu `cb0fe98`: Python 3.11+, GPL-3, `open(…, "w")` | Holds |
| **Baseline has `toril-copy-plain-markdown.patch` applied** | Not in `main`. The owner supplied the patch on 2027-01-01, and it applies cleanly. See Task 4 |
| `feat/toril-tui` may exist on a local machine (§8) | It did. Pushed on 2027-01-01 as `960241b`: the same 15 commits with only the email address changed |

## Review Focus

1. A private file mid-save: the temp file must never be readable by others, even briefly. (Task 2)
2. A symlink whose target is missing, or a link loop: write to where the link points, or fail; never replace the link. (Task 2)
3. A file whose group cannot be kept: do not grant its group permissions to a different group. (Task 2)
4. A crash journal from an older version holding a `.yaml` tab: keep the text, but never let a save put it over the YAML. (Task 3)
5. A search result whose note was deleted: a message, not a silent failure. (Task 1)

---

### Task 1: `feat/vault-search` brought up to date

Ahead of the other two, because Phase 2 rewrites `main.ts`.

**Files:**
- Modify (conflicts): `CLAUDE.md`, `src-tauri/src/lib.rs`, `src-tauri/src/menu.rs`
- Modify: `src/main.ts` (`syncMenuChecks`, the `SearchPanel` wiring), `ROADMAP.md`
- Add: the spec and this plan

**Interfaces:**
- Produces: crate `vaultsearch` (the eleventh in the CI list); menu ids `menu_search_vault`, `menu_toggle_search`.

- [x] **Step 1:** Check out `feat/vault-search` and merge `origin/main` into it. Merge, not rebase: the branch is already public.
- [x] **Step 2:** Resolve the conflicts.
  - `lib.rs`: keep both sides, `MenuChecks` plus the `setup` block, and `.manage(SearchState::default())`.
  - `menu.rs`: keep `main`'s `toggle(...)` items. Keep `search_vault` as a plain item. Rebuild the third one as `let toggle_search = toggle(app, "menu_toggle_search", "Search &Panel", None)?;`
  - `CLAUDE.md`: keep both sides in both places. Update "ten" logic crates to eleven, and add `-p vaultsearch` to the commands in §0.
- [x] **Step 3:** Fix two things Git merges cleanly but wrongly.
  - Add `menu_toggle_search: layout.railVisible && panes.railTab === "search"` to `checks` in `syncMenuChecks`. Without it the new menu item is never ticked.
  - In `openResult`, replace `openPath(path).then(…)` with `openPathOrReport(path)`, and call `searchBar?.openWith(query)` only when it returns `true`. `main` added that function because a bare `openPath` failure is invisible.
- [x] **Step 4:** Re-check `regex` under §2 (already in the branch's `Cargo.toml`), and record the result in the pull request.
- [x] **Step 5:** In `ROADMAP.md`, tick branch 6 and add a note dated 2026-12-31: Toril serves both audiences, by half (spec §1); H1 comes straight after Phase 0, then the spec's phases set the back-end order; Track M remains the front-end track and starts after Phase 2.
- [x] **Step 6:** Run every §10 check plus `cargo test -p vaultsearch`. Expected: all pass.
- [x] **Step 7:** In the dev harness, open Search with Ctrl+Shift+F, open a result, and check pane rectangles at 760, 860 and 1280 px (`CLAUDE.md` §12b). Add the real-window checks to `ON-DEVICE-VERIFICATION.md`.
- [x] **Step 8:** Commit the merge, then `docs: add the shared engine spec and the Phase 0 plan`.

**Found while doing it (2027-01-01):** the watcher put deleted notes back into search from `.trash/`, along with files that are not notes; and on Linux every read was reported as a change, so refreshing never stopped; and the Search tab opened an empty panel, because the rail looked for a panel called `search` and it is called `searchpanel`. The independent review then found that one very long line froze search, that results highlighted the wrong text, and that links got round the `.trash/` rule. All fixed here, each with a test that failed first.

---

### Task 2: `fix/atomic-write-metadata`

**Files:**
- Modify and test: `src-tauri/crates/fsatomic/src/lib.rs`
- Modify: `CLAUDE.md` §3.1, `CHANGELOG.md`

**Interfaces:**
- Produces: `atomic_write(path: impl AsRef<Path>, contents: &[u8]) -> io::Result<()>`, signature unchanged. Every existing caller gets the fix.
- Private: `resolve_target(path: &Path) -> io::Result<PathBuf>`; `#[cfg(unix)] mode_without_group(mode: u32) -> u32`. `write_temp(dir, target, contents)` keeps its signature, because the §3.1 gate test calls it.

- [x] **Step 1: Write the failing tests** (all `#[cfg(unix)]`). `mode(p)` returns `permissions().mode() & 0o7777`.

```rust
#[test] fn keeps_private_and_executable_modes()
// for m in [0o600, 0o755, 0o640]: set m, atomic_write, assert_eq!(mode(&f), m)

#[test] fn temp_file_carries_the_original_mode_before_the_swap()
// target 0o600; let tmp = write_temp(...); assert_eq!(mode(&tmp), 0o600)

#[test] fn writes_through_a_symlink()
// link in dir A -> target in dir B, relative link text;
// after the write: link is still a symlink, target holds the new bytes,
// neither A nor B contains a leftover temp file

#[test] fn writes_through_a_chain_of_links()      // a -> b -> file; both links survive
#[test] fn recreates_the_missing_target_of_a_link() // the link survives, the target now exists
#[test] fn refuses_a_link_loop()                  // a -> b -> a: Err, and both links survive

#[test] fn losing_the_group_never_widens_access() {
    assert_eq!(mode_without_group(0o640), 0o600);
    assert_eq!(mode_without_group(0o664), 0o644);
    assert_eq!(mode_without_group(0o6755), 0o755);
}
```

- [x] **Step 2:** Run `cargo test -p fsatomic`. Expected: it fails to compile (`mode_without_group`). Add a stub; the mode and link tests then fail.
- [x] **Step 3: Implement `resolve_target`.** Follow links with `symlink_metadata` and `read_link`, joining relative links to the link's own folder, for at most 40 hops, then return an error. Do not use `canonicalize`: it fails on a missing target, and on Windows it returns `\\?\` paths. `atomic_write` resolves first and uses the resolved path for the temp file, the rename and the folder sync.
- [x] **Step 4: Implement metadata in `write_temp`.** On Unix, when the target exists:
  1. Create the temp file with `create_new` and mode `0o600`.
  2. If its owner or group differs from the original, try `fchown` to both, then to the group alone.
  3. Set the original mode *after* `fchown`, which clears special bits. If the group could not be kept, set `mode_without_group(mode)`: group bits become the "other" bits, and setuid, setgid and sticky are dropped. If only the owner could not be kept, drop setuid.
  4. Then write, flush and sync.

  If setting the mode fails, return the error and remove the temp file. A new file keeps today's umask default. Windows behaviour is unchanged.
- [x] **Step 5:** Run the tests for `fsatomic`, `snapshots`, `trashbin`, `imgasset` and `fileops`. Expected: pass, including the unmodified `interrupted_save_leaves_original_intact`.
- [x] **Step 6:** Document the limits in the module comment and `CLAUDE.md` §3.1: extended attributes, POSIX ACLs and hard links are not kept, a file owned by someone else becomes the saver's, and Windows ACLs are untested.
- [x] **Step 7:** Commit `fix(fsatomic): keep permissions and write through symlinks`.

**Changed while doing it (2027-01-01):** permissions are set after the text is written, not before, because writing clears setuid and setgid. Linux access lists are now copied; without that, the mode's group bits would have let the group in. A link that Linux would refuse to follow, such as one another user left in `/tmp`, is refused. If a group or list cannot be kept, nobody the original blocked gets in.

---

### Task 3: `fix/refuse-unknown-types`

The spec names the command line and "Open with". Session restore and recent files also reach `openPath`, and a `.yaml` opened by an older version is in both lists, so the check goes inside the shared path.

**Files:**
- Create: `src/openfile.ts`; Test: `tests/openfile.test.ts`
- Modify: `src/main.ts` (`openPath`, `formatForPath` and its callers, the launch block, `recoverCrashedBuffers`), the `isOpenablePath` comment in `src/paths.ts`, `CHANGELOG.md`

**Interfaces:**
- Produces:

```ts
export class UnsupportedFileError extends Error {}
/** null = Toril has no safe editor for this file. */
export function formatForPath(path: string): DocFormat | null;
export function readForOpen(
  path: string,
  read: (path: string) => Promise<OpenedFile>,
): Promise<OpenedFile & { format: DocFormat }>;
/** A journal entry whose path Toril cannot edit comes back unsaved, with path null. */
export function detachUnsupported(entry: RecoveryEntry): RecoveryEntry;
```

- [x] **Step 1: Write the failing tests.**

```ts
it.each(["config.yaml", "a.txt", "a.md.exe", "noextension", ".env"])(
  "refuses %s without reading it", async (name) => {
    const read = vi.fn();
    await expect(readForOpen(`/v/${name}`, read)).rejects.toThrow(UnsupportedFileError);
    expect(read).not.toHaveBeenCalled();
  });
it("names the file and what does open", …)
  // message === "Toril can't edit config.yaml yet. It opens .md, .markdown and .html files."
it("maps .md .markdown .MD to markdown, .html .htm to html", …)
it("a journaled .yaml comes back with its text but no path", …)
  // path === null; content and name unchanged; a .md entry is returned unchanged
```

- [x] **Step 2:** Run `pnpm vitest run tests/openfile.test.ts`. Expected: FAIL, module not found.
- [x] **Step 3:** Implement `src/openfile.ts` on top of `isOpenablePath`, so there is still one extension list.
- [x] **Step 4:** Wire `main.ts`.
  - `openPath` calls `readForOpen(path, openFile)`.
  - Save As and create-note use `formatForPath(path) ?? "markdown"`, which is today's behaviour: there the user chose the name for a document they are writing.
  - The launch block's empty `catch` reports through `setStatus`, after the welcome fallback, so the message stays visible.
  - `recoverCrashedBuffers` maps entries through `detachUnsupported` first.
- [x] **Step 5:** Run `pnpm test` and `pnpm typecheck`. Expected: pass.
- [x] **Step 6:** Launch the debug build with a `.yaml` path, then pass one to the running window. Expected: the message both times, and the file's checksum unchanged. If no display is available, add it to `ON-DEVICE-VERIFICATION.md` and say so.
- [x] **Step 7:** Commit `fix(open): refuse files Toril would rewrite as Markdown`. The changelog must say that `.txt` files, which could be opened from the command line, are refused until Phase 3.

**Done 2027-01-01.** Checked in the real app on Linux, on a virtual screen: refused at launch and when passed to the running window, with all files unchanged. Opening through Windows Explorer is still unverified.

---

### Task 4: `fix/copy-plain-markdown` (runs first)

Moved to the front by the owner on 2026-12-31. It has its own branch and pull request; Tasks 1 to 3 start from `main` after it merges.

**Status (2027-01-01):** pull request #61 is merged. The review added three commits of fixes. Window checks on Windows are still to do.

**Base:** the owner's `toril-copy-plain-markdown.patch`. It makes Ctrl+C and Ctrl+X copy Markdown only, removes the needless backslashes, keeps formatting on partial selections, adds **Edit → Copy as Rich Text** (Ctrl+Shift+C), and remembers the last copied slice so that pasting inside Toril is exact.

**Files:** `src/editor/copy.ts` (new), `src/editor/serializer.ts`, `src/editor/milkdown.ts`, `src/main.ts`, `src-tauri/src/menu.rs`, `tests/copy.test.ts` (new), and the docs

- [x] **Step 1:** Apply the patch as the first commit. Do not commit the `.patch` file.
- [x] **Step 2:** Review it. Fix real defects in separate commits, each with a failing test first.
- [x] **Step 3:** All §10 checks pass, with the existing tests unmodified.
- [x] **Step 4:** Open the pull request, listing the real-window checks F1 to F5 as not verified unless they were run.

Task 1 also edits `main.ts` and `menu.rs`, so merge this first and expect small overlaps there.

---

## Later phases: order, and what to settle first

Each gets its own plan once the previous phase merges, checked against the code as it is then.

| Phase | Depends on | Settle in its plan |
|---|---|---|
| H1 `feat/repair-escaped-syntax` (owner decision, 2027-01-01: straight after Phase 0) | 0: vault search for the scan, `fsatomic` metadata fix for the write | It writes many files at once, before `docstore` exists. So for each file: snapshot it and stop if that fails, re-read it just before writing, and skip it if it changed since the preview or has unsaved edits in a tab. Move it onto `docstore` in Phase 1 |
| 1 `docstore` | H1 | Move `restore_snapshot` too. It also overwrites a note, and the spec's list omits it |
| 2 `EditorSurface` | 1, vault search | Who owns the front-matter strip. `liveSplit`, `loadEcho` and `properties.ts` are Markdown-only state in `main.ts`, and the interface does not mention them. Proposed: `RichSurface` owns all three, so `load` and `serialize` always mean the whole file |
| 3 `TextSurface` | 2 | (a) §3.3 auto-merges "everything else", which includes `.ini`, `.conf`, `.env`, `.sh` and `.py`, against its own reason for not merging configs. Proposed: merge only Markdown and `.txt`. (b) §3.5 would silently stop history and crash recovery for notes such as `secret-santa.md` or `id_cards.md`. Proposed: never apply it to Markdown or HTML. (c) `read_snapshot` returns a `String` and the journal has no encoding field; both need one for files that are not UTF-8 |
| 4 View Markdown | 3 | Nothing yet |
| 5 Config tools | 3 | Vet `taplo` |
| 6 SSH | 1, 3 | Windows spike first; vet the SFTP crate |
| 7 Nu | 1 and the go/stop test in the spec | The new repository is created here, not earlier |

Consider pulling one item from Phase 3 into Phase 0: history blobs and the crash journal are created with default permissions, so a `0600` note still leaves readable copies in the config folder.

This order also moves H3 to H5 in `ROADMAP.md` behind Phases 1 and 2, unless the owner says otherwise. H2 is closed by Phase 1.
