# Design: Shared Engine and Editor Surfaces

**Date:** 2026-12-31
**Status:** draft for owner review
**Baseline:** `main` at `5bf8dad` (v1.1.3), with `toril-copy-plain-markdown.patch` applied
**Lives at:** `docs/superpowers/specs/2026-12-31-shared-engine-and-surfaces-design.md`

## 0. Instructions for Claude Code

1. Read `CLAUDE.md`, then this file. `CLAUDE.md` §3 (data safety) outranks everything here.
2. Work **one phase at a time**, one branch per phase, in the order in §5. Do not start a
   phase until the previous one is merged.
3. Before coding a phase, write its plan in `docs/superpowers/plans/`, as earlier branches
   did. Confirm the facts in §2 against the code first; if one no longer holds, say so and stop.
4. Phases 1 and 2 are refactors. A user must not be able to tell they happened.
5. Stop and ask the owner about anything in §9. Do not decide those yourself.
6. Vet every new dependency under `CLAUDE.md` §2 at adoption. Versions here were looked up
   on 2026-12-31 and are not approvals.

**Kickoff prompt:**

> Read CLAUDE.md and docs/superpowers/specs/2026-12-31-shared-engine-and-surfaces-design.md.
> Verify the facts in §2 against the current code and report any that are wrong. Then write
> the plan for Phase 0 only, and wait for my approval before changing code.

## 1. Goal

Turn Toril from one Markdown editor into **a trustworthy file engine with an editor on top**,
so the same engine can later serve other Kovir Labs editors, starting with Nu.

The promise that ties the products together: *small editors that don't mangle your files,
don't phone home and don't bloat.*

**Who it is for** (owner, 2026-12-31): *"medical students come for the front end, the
developers come for the back end."* Each half of the design has a lead audience, and that
audience wins the trade-offs in its half:

| Half | Lead audience | What they come for |
|---|---|---|
| Rich surface (front end) | Medical students, radiologists, other note-takers | A pleasant way to write and study |
| Engine and text surface (back end) | Developers | Any plain-text file, handled safely |

Trust is shared: neither group forgives an editor that quietly changes a file. Work on one half
must not make the other worse.

What users get along the way:

| Capability | Phase |
|---|---|
| Open and safely edit any text file: `.txt`, YAML, TOML, JSON, logs | 3 |
| See and edit the raw Markdown behind a note | 4 |
| Error flags and a Format command for YAML, TOML and JSON | 5 |
| Edit files on a server over SSH | 6 |
| The same safety in Nu | 7 |

### Non-goals

- A VS Code or PyCharm competitor: no language servers, debugger, terminal or plugin system.
- Form-style editing of data files, or converting between YAML, TOML and JSON.
- Shared user interface between Toril and Nu (§2.4 explains why it is not possible).
- A new terminal app. See §8 for the one that may already exist.

## 2. What the code looks like today

Checked against the baseline commit unless noted.

### 2.1 The engine half is mostly built

Ten crates in `src-tauri/crates/` have no Tauri dependency and their own tests: `fsatomic`,
`snapshots`, `mergemd`, `fileops`, `trashbin`, `vaultscan`, `imgasset`, `mdhtml`, `mdrtf`,
`keystore`. **There is no big extraction to do.**

What is missing is the piece that uses them together. The rules for a safe save are split
between `src/main.ts` (`reconcile`, `recheckBeforeWrite`, `persistActive`, `saveTabsToDisk`)
and `src-tauri/src/commands/` (`save_file`, `merge_external`). Another app reusing the crates
would have to re-derive those rules, and that is where data gets lost.

### 2.2 The editor half is tightly coupled

- `src/main.ts` is about 2,200 lines around one shared Milkdown instance, `let editor: Editor`.
- `FormattingToolbar`, `StatusBar`, `Outline` and `SearchBar` each take that `Editor` directly.
- `DocFormat` is `"markdown" | "html"`, and `formatForPath` returns `"markdown"` for
  **every unknown extension**. The open dialog and drag-and-drop filter those files out, but a
  file passed on the command line or through "Open with" does not go through that filter. So
  `toril config.yaml`, one edit and a save already rewrites the file as Markdown. Reproduced
  with the real serializer: indentation is lost and the YAML no longer means the same thing.
- The front end ships as one bundle of about 1 MB (284 kB gzipped). Milkdown loads at
  startup whatever the file is.

### 2.3 Safety gaps this work must close

1. **`fsatomic::atomic_write` drops permissions and replaces symlinks.** Reproduced on Linux
   on 2026-12-31: a `0600` file became `0644`, a `0755` script became `0644`, and saving
   through a symlink replaced the link with a regular file and left the target unchanged. The
   first makes a private file readable by other users. Windows ACLs were not tested.
2. **A gap between check and write.** `merge_external` reads, then `save_file` writes, and
   nothing re-checks in between. Documented in `CLAUDE.md` §5; ROADMAP item H2.
3. **UTF-8 only.** `open_file` fails on any other encoding. Acceptable for notes, not for a
   general text editor.

### 2.4 Nu is a different kind of app

`kovirlabs/nu` at `cb0fe98`: Python 3.11+, PyQt6 and QScintilla, **GPL-3.0-or-later**.
Toril is TypeScript, Rust and Tauri, **Apache-2.0**. Two consequences:

- **Nu can share the Rust engine, not the screens.** The two UI toolkits have nothing in common.
- **Code flows one way.** Nu may use Apache-2.0 engine code. Code from Nu, much of it
  inherited from Mu's contributors, must not be copied into the engine or Toril. If Nu has a
  good idea, reimplement it from a description of the behaviour. (This is a working rule, not
  legal advice.)

Nu would benefit: `save_and_encode` in `mu/logic.py` opens the target with `"w"`, which
empties the file before writing. A crash at that moment loses the file.

## 3. Architecture

```
 Toril (Tauri)                                Nu (PyQt6)
 ┌──────────────────────────────┐            ┌──────────────┐
 │ controller, tabs, sidebar    │            │ its own UI   │
 │ ┌────────────┐ ┌───────────┐ │            └──────┬───────┘
 │ │RichSurface │ │TextSurface│ │                   │ Python binding
 │ │ (Milkdown) │ │(CodeMirror)│ │                   │ (Phase 7)
 │ └────────────┘ └───────────┘ │                   │
 └──────────────┬───────────────┘                   │
                │ Tauri commands                    │
 ┌──────────────┴───────────────────────────────────┴───────┐
 │ docstore: open, save, reconcile, history, conflict copies │
 ├──────────────────────────┬───────────────────────────────┤
 │ LocalStorage             │ SftpStorage (Phase 6)         │
 ├──────────────────────────┴───────────────────────────────┤
 │ fsatomic · snapshots · mergemd · fileops · trashbin · …   │
 └──────────────────────────────────────────────────────────┘
```

Two seams carry the design. Everything else stays as it is.

### 3.1 Seam one: `docstore` (new Rust crate)

The one place that knows how to save safely. No Tauri dependency. The caller supplies the
clock and the history folder, as `snapshots` already requires. Illustrative shape:

```rust
/// sha256 of the raw bytes. Opaque to callers.
pub struct Revision(String);

pub enum Expected {
    Revision(Revision), // normal save: disk must still be what we loaded
    Absent,             // new file: must not exist
    Any,                // Save As over a file the user picked in the dialog
}

pub enum SaveOutcome {
    Saved { revision: Revision },
    Diverged { theirs: Vec<u8>, revision: Revision }, // nothing written
    Missing,                                          // nothing written
}

pub trait Storage: Send + Sync {
    fn read(&self, path: &str) -> Result<Vec<u8>, StoreError>;
    /// Replace the file atomically, or fail leaving the original intact.
    fn replace(&self, path: &str, bytes: &[u8], expected: &Expected)
        -> Result<SaveOutcome, StoreError>;
}
```

Rules:

- `docstore` handles **bytes**. Decoding is a separate module (§3.4).
- The revision is re-checked inside `replace`, as late as possible before the rename. This
  shrinks the gap in §2.3 from an IPC round trip to moments. It does not remove it: ordinary
  filesystems have no compare-and-swap. Keep the pre-write snapshot so a clobbered version
  stays recoverable, and word `CLAUDE.md` accordingly.
- History is recorded from bytes `docstore` already read. `snapshot_existing` reads the local
  disk by path, so it cannot serve remote files.
- History stays best-effort and never blocks a save.
- Policy stays in `src/sync.ts`: `docstore` reports what is true, the app decides what to do.

### 3.2 Seam two: `EditorSurface` (TypeScript)

What the controller needs from any editor. `main.ts` must stop importing Milkdown.

```ts
interface EditorSurface {
  readonly kind: "rich" | "text";
  load(content: string, options: { docType: DocType; caret: "start" | CaretSnapshot }): void;
  serialize(): string;
  caret(): CaretSnapshot;
  focus(): void;
  onChange(callback: () => void): void;
  /** Per-tab editor state (undo, selection). Opaque to the controller. */
  park(): unknown;
  resume(state: unknown): void;
  destroy(): void;

  // Absent means the feature does not apply, and its UI is hidden.
  readonly find?: FindSupport;
  readonly outline?: OutlineSupport;
  readonly stats?: StatsSupport;
  readonly formatting?: FormattingSupport; // rich only
}
```

`TextSurface` uses CodeMirror 6, the choice `CLAUDE.md` already names for source editing.
CodeMirror state is a plain value, so text tabs keep their own undo history from day one.
Doing the same for `RichSurface` is ROADMAP branch 24; the interface allows it, this spec does
not require it.

### 3.3 Document types

Replace `DocFormat` and `formatForPath` with one table in `src/doctypes.ts`:

| Type | Extensions | Surface | Auto-merge |
|---|---|---|---|
| markdown | `.md` `.markdown` | rich (text via Phase 4) | yes |
| html | `.html` `.htm` | rich | no, as today |
| yaml, toml, json | `.yaml` `.yml` `.toml` `.json` | text | **no** |
| plain | everything else | text | yes |

- **Unknown means plain text, never Markdown.**
- Data files are not auto-merged: a clean line merge can still produce a broken or wrong
  config. Show the conflict banner instead.
- A file with a NUL byte in its first 8 KB, unless it has a UTF-16 byte-order mark, is binary.
  Refuse it with a clear message.

### 3.4 Text fidelity

For the text surface: **open, change nothing, save gives identical bytes.** Change one line,
and only that line differs.

- Detect UTF-8, UTF-8 with BOM, UTF-16 with BOM, then fall back to a legacy guess
  (`encoding_rs` and `chardetng` are candidates). Show the encoding in the status bar.
- Save in the original encoding. If a typed character cannot be represented, refuse and offer
  to save as UTF-8. Never substitute `?`.
- CodeMirror normalizes line breaks. For uniform CRLF files, convert on load and restore on
  save. For mixed endings, set its line separator to `\n` so each stray `\r` stays in the text.
- Never add or remove a final newline, or trim trailing spaces.

Markdown and HTML keep their existing path, including the BOM handling in `frontmatter.ts`.

### 3.5 Sensitive files

Editing config files means editing secrets, and Toril keeps local copies in history and the
crash journal.

- Record **no history and no journal entry** for names such as `.env*`, `*.pem`, `*.key`,
  `id_*`, `*credentials*` and `*secret*`. Keep the list in one tested function. Say so in the
  status bar: "History is off for this file."
- On Unix, create the history folder as `0700` and its files, and the journal, as `0600`.

## 4. Remote editing over SSH

This is the owner's design: pull the file, edit locally, push on save. One refinement: the
working copy lives in the open tab and the crash journal, which Toril already has, instead of
a loose temp file on disk. That leaves no stray copies of server configs behind.

### 4.1 Connection: use the system `ssh`

Run the installed OpenSSH client and speak SFTP over its input and output:

```
ssh -o BatchMode=yes -o ConnectTimeout=10 -s -- <host> sftp
```

| Option | Verdict |
|---|---|
| **System `ssh` with `openssh-sftp-client` (MIT)** | **Chosen.** The user's `~/.ssh/config`, agent, jump hosts and known hosts just work. Toril never handles a key or password |
| `russh` and `russh-sftp` (Apache-2.0) | Fallback. Needs nothing installed, but Toril would own key handling, host verification and config parsing |
| `ssh2` | Rejected: binds a C library |

Costs of the choice: Windows may not have the OpenSSH client enabled, so detect that and
explain how to turn it on. Confirm in a spike that the crate works on Windows with a plain
child process, before building on it.

Security rules:

- Pass arguments as a list, never through a shell. Reject host names that start with `-`.
- Version 1 supports keys and agents only. Never ask for or store a password.
- Never weaken host key checking. For an unknown host, tell the user to connect once from a
  terminal.
- Connect only when the user opens a remote file, and only to that host. Update the "does not
  phone home" wording in the README to say exactly that.

### 4.2 Saving

1. Resolve symlinks. Record mode, owner and group.
2. Read the remote file and compare it with the expected revision. If it differs, stop and use
   the existing conflict flow.
3. Snapshot the old bytes locally.
4. Create a new, exclusive temp file in the same folder, with the original mode. Write it and
   sync it with `fsync@openssh.com` if the server offers it.
5. Check the original's size and modified time once more.
6. Rename over the original with `posix-rename@openssh.com`.

When that cannot work, **ask before writing in place**, and say that an interrupted write could
leave a partial file. The cases are: no `posix-rename` support, a folder that is not writable,
or a replacement that would change the file's owner. No `sudo` support in version 1.

If the connection drops during a save, reconnect and read the remote file:

| Remote content is | Then |
|---|---|
| the new bytes | the save worked |
| the old bytes | retry |
| anything else | conflict flow |

Keep the tab dirty until one of those is settled.

### 4.3 Behaviour

- A remote file's path is a string, `sftp://host/absolute/path`. Test every helper that takes
  a path (`basename`, `isAtOrUnder`, `startsWith` checks, recent files, session restore).
- There is no file watcher. Re-check on window focus and always before saving.
- **Autosave never writes to a server.** It updates the crash journal only.
- On startup, restore remote tabs as "not connected". Do not connect without being asked.
- UI for version 1: **File → Open from Server…**, a host list read from `~/.ssh/config`, and a
  folder browser that loads one level at a time. No remote sidebar, search or trash.

## 5. Phases

Each phase ships by itself and is worth having if the work stops there.

### Phase 0: Clear the way
Four small branches.
- Merge the copy fix.
- Bring `feat/vault-search` up to date. It is 1 commit ahead of and 53 behind `main`. A trial
  merge conflicts in `CLAUDE.md`, `src-tauri/src/lib.rs` and `src-tauri/src/menu.rs`. Do it
  first, because it also changes `main.ts`, which Phase 2 rewrites.
- `fix/atomic-write-metadata`: keep permissions and write through symlinks (§2.3).
- `fix/refuse-unknown-types`: apply the existing extension check to files from the command line
  and "Open with", and refuse the rest with a message (§2.2). Phase 3 replaces the refusal with
  the text surface.

**Gate:** new `fsatomic` tests for `0600`, `0755` and a symlink; a test that a `.yaml` launch
path never reaches the Markdown serializer; and the existing suites.

### Phase 1: `feat/docstore`
Build the crate with `LocalStorage` only, and move `save_file`, `merge_external`,
`write_conflict_copy` and history capture onto it. `open_file` and `save_file` start returning
a revision. Closes H2.

**Gate:** `cargo test -p docstore`, including an external write landing between load and save
(nothing overwritten), a file deleted in between, history failure not blocking a save, and
`Any` used only by Save As. No visible change.

### Phase 2: `refactor/editor-surface`
Add `EditorSurface`, wrap Milkdown as `RichSurface`, and move toolbar, status bar, outline and
find onto it.

**Gate:** all existing tests pass without weakening any. A test asserts that `main.ts` and
`src/ui/` do not import `@milkdown/*`. No visible change.

### Phase 3: `feat/text-surface`
Document types, `TextSurface`, encodings, line endings and sensitive files (§3.3 to §3.5).
Highlighting for YAML, TOML and JSON. Add "All files" to the open dialog. Load each surface on
demand, so a text file never loads Milkdown.

Leave the sidebar listing Markdown by default, with a "Show all text files" option.

Do not register `.txt` or config extensions with the installer yet. First verify on Windows
that doing so cannot take over the user's current default app.

**Gate:** a byte-identity test over a fixture folder (every encoding, CRLF, mixed endings, no
final newline, trailing spaces) plus randomized files. Unknown extensions never reach the
Markdown serializer.

### Phase 4: `feat/view-markdown`
A toggle between the rich and text views of the same note.
- There is only ever one buffer. Switching serializes the view being left and loads the other.
- **Looking is not editing.** Toggling an unmodified note shows its exact bytes on disk, not
  Toril's normalized form, and leaves the tab clean.

**Gate:** toggle there and back on every `roundtrip.test.ts` fixture: same bytes, still clean.

### Phase 5: `feat/config-tools`
- **Check:** flag syntax errors as the user types, with line and column. `yaml` and
  `smol-toml` are already dependencies.
- **Format:** runs only on request, shows a diff first, and is **refused unless proven safe**,
  the same discipline as `escapes.ts`.

| Format | Approach | Proof required |
|---|---|---|
| JSON | Change whitespace only. Do not use `JSON.parse` and `stringify`: that alters large numbers and drops duplicate keys | Identical token sequence |
| YAML | `yaml` document API | Same data, scalar source text, anchors and tags, and the same comments attached to the same nodes. This repo has already seen that API move a comment |
| TOML | `taplo` (MIT, Rust), if it passes vetting. `smol-toml` drops comments | Same data, and the same comments attached to the same keys |

If TOML formatting fails vetting, ship TOML with checking only.

**Gate:** a corpus of real config files. Every result passes its proof or is refused, and
formatting twice equals formatting once.

### Phase 6: `feat/remote-ssh`
§4. Start with the Windows spike.

**Gate:** drive `SftpStorage` against OpenSSH's `sftp-server` binary over pipes, which needs no
network. Cut the connection at each save step and assert the remote file is always wholly old
or wholly new. Then test by hand against a real server from Windows.

### Phase 7: Nu, and only then a separate engine
1. Bind `docstore` to Python with PyO3 as a wheel, and use it for saves in Nu. Encoding
   cookies and Nu's own trimming rules stay in Nu, which passes finished bytes.
2. Once Nu ships a release using it, move the crates to their own repository and publish them.

Do not split the repository earlier. Until a second app depends on it, a separate repository
adds release work and no benefit.

**Go or stop:** continue only if Nu wants at least two of history, conflict merging and remote
editing. If it only needs safe saves, write the temp-file-and-rename logic in Python and stop.
That small fix is worth making in Nu now, whatever happens here.

## 6. Performance, for the "replace Notepad" goal

Measure before promising. Add a repeatable startup and open-file benchmark in Phase 3. These
are starting targets, to be revised against the first real numbers on the owner's Windows PC:

| Measure | Target |
|---|---|
| Launch to typing in a small `.txt` | under 1 second |
| Open a file up to 10 MB | full features |
| 10 to 100 MB | opens with highlighting, checking, history and journal off, and says so |
| Over 100 MB | refused with a clear message |

Huge logs need a viewer that reads in pieces. That is separate work, not part of this spec.
Do not advertise Toril as a Notepad replacement until the first row is met.

## 7. Risks

| Risk | Response |
|---|---|
| Phase 2 breaks subtle behaviour in `main.ts` | Move one consumer at a time, tests green at each commit, then run `ON-DEVICE-VERIFICATION.md` |
| The app grows into an IDE | §1 non-goals. New surfaces need their own spec |
| Two editors double the maintenance | Shared features go through `EditorSurface`, or are not offered |
| A formatter damages a config | Proof before write, diff first, history snapshot |
| Too much for one maintainer | Every phase is a stopping point. Phases 0 to 4 are the core |

## 8. Related loose ends

- **Toril-TUI.** `ROADMAP.md` says a terminal version's MVP was built on `feat/toril-tui` and
  parked. That branch is not on GitHub. If it exists on a local machine, push it. It edits
  Markdown source on the same crates and would run directly on a server, so it could be the
  engine's second consumer before Nu.
- **Command line.** Toril already opens a file passed as an argument. When a window is already
  open, the second launch's working folder is ignored (`_cwd` in `src-tauri/src/lib.rs`), so a
  relative path such as `toril notes.md` can resolve to the wrong place. Fixing that, putting
  `toril` on the PATH, and a `--wait` flag so Git can use it as an editor would be one small
  separate branch.

## 9. Owner decisions

Claude Code must not settle the open ones. A default applies to planning only.

1. **Who is it for? Decided 2026-12-31: both, by half** (§1). The phases here are mostly back
   end, so developers set their order. Track M (medical) in `ROADMAP.md` stays open as the
   front-end track. Its items build on the rich surface, so start them after Phase 2, which
   changes how that surface plugs in. In Phase 0, add a dated note to `ROADMAP.md` saying this.
2. **Reversed decisions.** `CLAUDE.md` §8 and §12 dropped source view and deferred YAML, TOML
   and JSON. *Default: this spec replaces those entries. Update both documents in Phase 3.*
3. **Remote history.** Keep local version history for remote files? *Default: yes, except the
   sensitive names in §3.5, with a per-host off switch.*
4. **Engine name.** *Default: none until Phase 7.*

## 10. Done means

For every phase: `pnpm test`, `pnpm typecheck`, `pnpm build`, the crate tests, `cargo fmt` and
`cargo clippy` are clean; `CLAUDE.md` (contract and structure), `ROADMAP.md` and `CHANGELOG.md`
are updated in the same pull request; anything only a real window can show is added to
`docs/ON-DEVICE-VERIFICATION.md`; and the pull request lists what was not verified.
