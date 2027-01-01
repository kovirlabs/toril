# H1: Repair Notes Damaged by Earlier Saves — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One explicit action that finds the notes in the open folder whose Obsidian syntax was broken by Toril before v1.1.2, shows every change, and repairs the ones the user keeps ticked.

**Architecture:** Rust finds the files and writes them. TypeScript decides what to change, because only the editor's own parser can prove a change is safe. The repair edits the original text and only removes characters, so a repaired note is never reformatted the way open-and-save would.

**Tech Stack:** TypeScript strict, Milkdown 7.21.1, Vitest; Rust, `vaultsearch`, `snapshots`, `fsatomic`. No new dependency.

**Spec:** `ROADMAP.md`, H1. Order: after Phase 0, before Phase 1 of `docs/superpowers/specs/2026-12-31-shared-engine-and-surfaces-design.md`.

## What the old version did (measured 2027-01-01 by running its serializer)

| Written | Saved by v1.1.1 | In H1 |
|---|---|---|
| `[[Note]]`, `![[x.png]]` | `\[\[Note]]`, `!\[\[x.png]]` | yes |
| `[[my_note]]`, `[[a~b]]`, `[[a [y]]]` | `\[\[my\_note]]`, `\[\[a\~b]]`, `\[\[a \[y]]]` | yes: the escapes inside the link too, or it points to the wrong note |
| `[[https://a.b/c]]` | `\[\[<https://a.b/c>]]` | yes |
| `[[x\|y_z]]` in a table | `\[\[x\|y\_z]]` | yes, and `\|` must stay |
| `> [!tip]`, `> [!my_type]` | `> \[!tip]`, `> \[!my\_type]` | yes |
| `#my_tag` at the start of a line | `\#my\_tag` | yes |
| `==high_light==` at the start of a line | `\==high\_light==` | yes |
| `^block_id` at the end of a line | `^block\_id` | yes |
| `figure [1]`, `snake_case`, `~3 cm` | `figure \[1]`, `snake\_case`, `\~3 cm` | no: it looks the same in Obsidian |
| `$a_b$` | `$a\_b$` | no: `\_` is also real LaTeX, so the original cannot be known |
| `$\{x\}$` | `${x}$` | no: the characters are gone. See "Found while planning" |

The old version never escaped the closing `]]`. `\[\[Note\]\]` was therefore typed by a person, and is left alone.

## Global Constraints

- `CLAUDE.md` §3 outranks everything here. The repair is never automatic (§3: no unrequested rewrites).
- A note without damage is never written. In a repaired note, every byte that is not a removed character is unchanged: CRLF, BOM, front matter, trailing spaces.
- A change is kept only if the note still parses to the same document.
- Previous content is in version history **before** a note is written. If that fails, the note is not written.
- A note that changed since it was previewed is not written.
- All disk access in Rust; conversion and parsing only through `serializer.ts`. Never `npx tsc`.
- One branch, `feat/repair-escaped-syntax`, one pull request, one independent review.

## Review Focus

1. A note **about** this syntax (`` `\[\[x]]` `` in code, or a fenced example): unchanged. (Task 1)
2. The note is open with unsaved edits: skipped, with the reason shown. (Task 3)
3. The note changes on disk between preview and repair: not written, and reported. (Task 2)
4. The list is long, or one write fails: the rest continue, and the summary counts are true. (Task 3)
5. A note that is a link to a file outside the folder: not listed and not written. (Task 2)

---

### Task 1: Decide what to repair

**Files:**
- Create: `src/editor/repair.ts`, `tests/repair.test.ts`
- Modify: `src/editor/escapes.ts` (`search` takes its candidate list as an argument and is exported), `src/editor/serializer.ts`

**Interfaces:**
- Produces:

```ts
// repair.ts — pure
/** Removals inside damaged Obsidian syntax only, outside code. */
export function findDamage(body: string): Candidate[];
/** The body with every provably safe removal made; the input itself if there is none. */
export function repairBody(body: string, same: (candidate: string) => boolean): string;
// serializer.ts — splits off front matter, supplies the real parser as the proof
export function repairNote(editor: Editor, file: string): string;
```

- [ ] **Step 1: Write the failing tests**, on the real parser (`useCanonical` with commonmark, gfm and emoji, as in `tests/roundtrip.test.ts`):
  - every "yes" row of the table: `repairNote(saved) === written`;
  - every "no" row, `\[\[Note\]\]`, inline code, a fenced block, an indented block and an HTML block: `repairNote(x) === x`;
  - a file with CRLF, a BOM, front matter containing `"\[\[Note]]"`, trailing spaces and `*` bullets: only the damaged link in the body changes;
  - `repairNote(repairNote(x)) === repairNote(x)` for all of the above;
  - 200 random notes assembled from the table's rows and ordinary text: the result parses to the same document, and is the input with characters removed.
- [ ] **Step 2: Run** `node_modules/.bin/vitest run tests/repair.test.ts`. Expected: FAIL, `repairNote` is not defined.
- [ ] **Step 3: Implement.** Match damaged spans line by line with the code-span and fence tracking already in `escapes.ts`. Inside a span, candidates are `\` before `[`, `_`, `~`, `<`, `*`, `&`, `#`, `=` and the `<…>` autolink pair; never `\|`. Verify all of them together first (one parse), then bisect.
- [ ] **Step 4: Run** the new file, then the whole suite. Expected: PASS, with no change to `tests/escapes.test.ts`.
- [ ] **Step 5: Commit** `feat(repair): find and undo escaped Obsidian syntax`.

### Task 2: Find the files, and write one safely

**Files:**
- Modify: `src-tauri/crates/vaultsearch/src/lib.rs`, `src-tauri/crates/fsatomic/src/lib.rs`, `src-tauri/src/commands/mod.rs`, `src-tauri/src/lib.rs`, `src/ipc.ts`, `dev-harness.html`, `CLAUDE.md` §5
- Create: `src-tauri/src/commands/repair.rs`

**Interfaces:**
- Produces:

```rust
// vaultsearch
pub fn paths_containing_any(&self, needles: &[&str]) -> Vec<PathBuf>;  // sorted
pub fn allows_write(&self, path: &Path) -> bool; // indexed, not a link, inside the root
// fsatomic: Ok(false) = the file no longer holds `expected`; nothing was written
pub fn write_if_unchanged(path: impl AsRef<Path>, expected: &[u8], contents: &[u8]) -> io::Result<bool>;
// commands
fn find_repair_candidates(state) -> Result<RepairCandidates, String>; // { paths, skipped }
fn repair_note(app, state, path: String, expected: String, content: String) -> Result<bool, String>;
```

```ts
export function findRepairCandidates(): Promise<{ paths: string[]; skipped: SkippedFile[] }>;
export function repairNoteOnDisk(path: string, expected: string, content: string): Promise<boolean>;
```

- [ ] **Step 1: Write the failing crate tests.** `vaultsearch`: finds a note holding `\[`; ignores `.trash/`, a linked note and an empty index; `allows_write` is false for a link, for `../x.md` and for a path that is not indexed. `fsatomic`: writes when the bytes match; returns `false` and leaves the file untouched when one byte differs; a missing file is an error and is not created; mode `0600` is kept.
- [ ] **Step 2: Run** `cargo test -p vaultsearch -p fsatomic`. Expected: FAIL to compile, functions missing.
- [ ] **Step 3: Implement.** `find_repair_candidates` rebuilds the index first, so it never works from old text; needles are `\[`, `\_`, `\#`, `\=`. `repair_note` checks `allows_write`, calls `snapshots::snapshot_existing` and returns its error, then `write_if_unchanged`, then `snapshot_on_save`. Note in `CLAUDE.md` §5 that a very small gap remains between check and rename, and that `docstore` (Phase 1) takes this function over.
- [ ] **Step 4: Run** the crate tests, `cargo test --workspace`, fmt and clippy. Expected: PASS.
- [ ] **Step 5: Commit** `feat(repair): find candidates and write only unchanged notes`.

### Task 3: The dialog

**Files:**
- Create: `src/ui/repair.ts`, `tests/repair-dialog.test.ts`
- Modify: `src/main.ts`, `src-tauri/src/menu.rs`, `src/styles/chrome.css`, `dev-harness.html`

**Interfaces:**
- Consumes: `repairNote`, `findRepairCandidates`, `repairNoteOnDisk`, `openFile`.
- Produces: menu id `menu_repair_notes`, **File → Repair Damaged Notes…**; and

```ts
export interface RepairDeps {
  find(): Promise<{ paths: string[]; skipped: SkippedFile[] }>;
  read(path: string): Promise<string>;
  repair(content: string): string;
  write(path: string, expected: string, content: string): Promise<boolean>;
  hasUnsavedEdits(path: string): boolean;
}
export class RepairDialog { constructor(deps: RepairDeps); open(): Promise<void>; }
```

What the user sees:

```
Repair damaged notes
Versions before 1.1.2 could break Obsidian links when saving.
12 notes can be repaired. Nothing has been changed yet.

[x] Cardiology/Murmurs.md     3 changes
      - See \[\[Aortic\_stenosis]]
      + See [[Aortic_stenosis]]
[ ] Meta/Syntax notes.md      1 change
...
1 note has unsaved edits and was left out: Today.md

                         [Cancel]  [Repair 11 notes]
```

Afterwards: "11 notes repaired.", any that were not and why, and **Undo**.

- [ ] **Step 1: Write the failing tests** with fake dependencies: nothing is written before the button is pressed; unticked notes are not written; no damage shows "No damaged notes found."; a note with unsaved edits is left out and named, also when the edit happens while the dialog is open; `write` returning `false` or throwing is reported and the rest continue; Undo calls `write` with the two contents swapped, for repaired notes only; note text containing `<img onerror>` is shown as text; Cancel stops a scan in progress; Escape closes, and focus returns.
- [ ] **Step 2: Run** the file. Expected: FAIL, module missing.
- [ ] **Step 3: Implement.** Yield to the window between notes and show progress. A repair only removes characters within lines, so compare line by line; `lineDiff` is not needed. Show the first 20 changed lines of a note, then "and N more". With no folder open, the status bar says "Open a folder first."
- [ ] **Step 4: Drive it** in the harness, with damaged notes added to its fixtures. Repair, Undo, and check that an open tab without edits shows the new text and is not marked as edited. Measure for overlap at 600, 760 and 1280 px (`CLAUDE.md` §12b).
- [ ] **Step 5: Time it** on a generated folder of 2,000 notes, 200 of them damaged, and write the number in the pull request.
- [ ] **Step 6: Docs.** `CHANGELOG.md`; tick H1 in `ROADMAP.md`; `CLAUDE.md` §4, §5 and §8; a section I in `docs/ON-DEVICE-VERIFICATION.md` (repair a **copy** of a real vault, open it in Obsidian, check the links, Undo).
- [ ] **Step 7: Run everything, commit** `feat(repair): review and repair damaged notes`, then the independent review.

## Found while planning: saving still damages some LaTeX math

Not part of H1. Editing and saving a note with the current version removes the backslash from
`\{`, `\}`, `\,`, `\%` and `\|` inside `$…$`, and turns `\\` in the middle of a line into `\`.
`$\{1, 2\}$` is saved as `${1, 2}$`. Markdown reads those backslashes as escapes, and Toril has
no notion of math. It is recorded as H0b in `ROADMAP.md`. The repair cannot bring those
characters back; version history can, where it has an earlier copy.
