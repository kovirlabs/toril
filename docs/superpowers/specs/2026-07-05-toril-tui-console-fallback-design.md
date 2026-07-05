# Toril-TUI — a console front-end for Toril (webview-free fallback)

**Date:** 2026-07-05
**Status:** Design approved; ready for implementation planning
**Branch:** `feat/toril-tui`

---

## 1. Context & goal

Toril is a desktop WYSIWYG markdown editor (Tauri + TypeScript + Milkdown). Its
GUI needs a system webview (WebView2 / WebKitGTK), so it cannot run over SSH, on
a headless server, or on a box without those runtimes.

**Goal:** a terminal (TUI) front-end — *Toril-TUI* — that lets a user browse and
edit the **same vault** from a console where the GUI can't run. It should be a
genuinely inviting writing space (friction-free, consistent keybindings, rendered
markdown in the terminal — "nicer than nano"), not a bare fallback. It is fine to
lean on a proven editing engine underneath.

**Primary use case:** webview-free fallback — parity of file/vault operations and
data-safety over remote/headless sessions, with a pleasant writing surface.

### Why this is architecturally clean
The desktop app is already a thin front-end over dependency-light, webview-free
Rust crates (`fsatomic`, `vaultscan`, `mdhtml`, `mdrtf`, `trashbin`, `imgasset`).
Toril-TUI is a **second thin front-end on the same core** — a native Rust binary
that links those crates directly (no Tauri, no webview, no IPC).

A key property: because it depends only on webview-free crates, the TUI crate
**builds, tests, and runs in environments where the desktop app cannot even
link** — including CI and headless dev boxes. Its gate is runnable everywhere,
consistent with the §0 rationale for splitting the crates out in the first place.

### The data-safety dividend (why a terminal is *safer* on §3.2)
A terminal editor edits the **markdown source text directly**; a preview is a
one-way render for viewing, never a save source. So there is literally **one
representation** (the text buffer) and **no WYSIWYG⇄markdown round-trip**. Files
save **byte-for-byte**, with none of the desktop app's tight→loose list / `---`→
`***` normalization. This is strictly *better* Obsidian-vault fidelity (§1) than
the desktop app, and it eliminates the §3.2 divergence risk by construction.

---

## 2. Non-goals (YAGNI)

- **Not WYSIWYG.** A terminal has no browser DOM; true inline WYSIWYG is out.
- **No inline semi-WYSIWYG** (rendering markdown in place, hiding `**` markers) in
  this project. It is essentially a mini-ProseMirror-in-terminal (cursor mapping,
  editing rendered text) and reintroduces the round-trip complexity §3.2 warns
  against. Possible *future* evolution, not now.
- **No clipboard-image paste** (`imgasset`) — terminals have no image clipboard.
- **No math** (deferred in the desktop app too).
- Not a replacement for the desktop app; a peer front-end for a different context.

---

## 3. Architecture

### 3.1 Crate location
A new Cargo **workspace member `src-tauri/tui/`** (crate name `toril-tui`, a
`[[bin]]`), joining the existing workspace beside `src-tauri/crates/*` and
depending on them. This keeps all Rust in one workspace and one `cargo`
invocation. (`src-tauri/third-party/glib` remains `exclude`d.)

*Decision recorded:* shared `src-tauri/` workspace chosen over a separate
top-level workspace, accepting a non-Tauri crate living under `src-tauri/` for the
benefit of one build graph and direct `path` deps on the shared crates.

### 3.2 Reuse map (shared crates, unchanged)
| Crate | Used for | Notes |
|---|---|---|
| `fsatomic` | open (`read_to_string`) + **atomic save** (`atomic_write`) | identical §3.1 guarantee |
| `vaultscan` | file-tree sidebar (`scan` → `FileNode[]`) | direct |
| `trashbin` | delete → `.trash/`, restore | direct (Phase 2) |
| `mdrtf` | RTF export | inert output, no sanitize (Phase 2) |
| `mdhtml` | HTML export | **needs a Rust sanitizer** — Phase 3, see §7 |
| `imgasset` | — | N/A in a terminal, skipped |

### 3.3 New dependencies (all vetted healthy per §2)
- **ratatui** (0.30.x) — the de-facto Rust TUI framework.
- **crossterm** — ratatui's terminal backend (input, raw mode, alt-screen), used
  via `ratatui::crossterm` (not a separate dep).
- **edtui** (≥ 0.11) — maintained editor widget for the ratatui **0.30** ecosystem
  (`ratatui-core`/`ratatui-widgets`). Used in **emacs (modeless) mode** for
  friction-free, no-modes editing. *(Chosen over `tui-textarea`, which pins
  ratatui 0.29 and is ~21 months stale — a §2 health decision. edtui is
  vim-capable but we always construct `EditorEventHandler::emacs_mode()`.)*
- **dirs** — resolve a per-user config dir for TUI state.
- *Preview:* a small **in-crate** markdown→`ratatui::Text` renderer (not
  `termimad`, which renders to stdout and doesn't compose with ratatui's buffer).
- *(Phase 3 only)* **ammonia** — maintained Rust HTML sanitizer, to satisfy §3.3
  before writing exported HTML.

> **Byte-exact note (edtui):** load via `edtui::Lines::from(content)`, read back
> via `String::from(state.lines.clone())`. edtui splits with `str::lines()` and
> re-appends an empty row on a trailing `\n`, so LF content round-trips
> byte-for-byte (§3.2). CRLF is normalized to LF (acceptable for `.md`, as the
> desktop app also normalizes).

Each must be confirmed non-deprecated with recent releases at add time (§2).

---

## 4. Module layout — small, single-purpose, testable units

`src-tauri/tui/src/`:

| Module | Responsibility | Pure/testable core |
|---|---|---|
| `main.rs` | entry; parse optional launch path; init + **panic-safe** terminal restore; run loop | — |
| `app.rs` | `App` state (vault root, tree, open buffer(s), focus/mode, dirty) + event dispatch (orchestrator) | state transitions |
| `vault.rs` | the **one** bridge to the shared crates (open / save / scan / trash / export) | thin, mockable |
| `editor.rs` | wraps `edtui` (emacs mode): load, text via `String::from(lines)`, dirty flag | highlight-span computation |
| `preview.rs` | render current buffer via the in-crate markdown renderer; throttle | — |
| `tree.rs` | sidebar over `vaultscan::FileNode`; flatten/select/open | flatten + selection |
| `search.rs` | in-document find (offsets), next/prev | find offsets (port the desktop `findInText` idea) |
| `keymap.rs` | **central keybinding → action registry (one place)** | key→action resolution |
| `ui.rs` | ratatui layout: tree │ editor │ preview, tab bar, status bar, hints | — |
| `theme.rs` | light/dark palettes mirroring desktop themes | — |
| `config.rs` | load/save TUI state (last folder, theme, prefs) via `dirs` | serde shape |

**Orthogonality note:** `keymap.rs` is deliberately the single action registry the
review recommended (CODE_QUALITY.md R4) — every input surface resolves through it,
so "add an action" is a one-entry change. New code follows CLAUDE.md §14.

---

## 5. UX, layout & keybindings

### 5.1 Layout (ratatui)
```
┌───────────┬────────────────────────────┬──────────────────┐
│  tree     │  editor (edtui, modeless)  │  preview         │
│ (Ctrl-\)  │  syntax-highlighted source │  (rendered,      │
│           │                            │   Ctrl-Shift-\)  │
├───────────┴────────────────────────────┴──────────────────┤
│ status: 342 words · 1.9k chars · ~2 min · Ln 12, Col 4    │
│ hints: ^S save  ^O open  ^F find  ^\ tree  ^Q quit         │
└────────────────────────────────────────────────────────────┘
```
Tree and preview panes are independently toggle-able; the editor is always
present. Modals overlay: Find bar, open prompt, confirm dialogs.

### 5.2 Keybindings — mirror desktop §8 for muscle memory
| Key | Action |
|---|---|
| Ctrl-S / Ctrl-Shift-S | Save (atomic) / Save As |
| Ctrl-O / Ctrl-Shift-O | Open file / Open folder |
| Ctrl-N | New buffer |
| Ctrl-F | Find (in document) |
| Ctrl-\ / Ctrl-Shift-\ | Toggle tree / toggle preview |
| Ctrl-E | Export (RTF in Phase 2; HTML in Phase 3) |
| Ctrl-Q | Quit (dirty-guarded) |
| Esc | Close modal / cancel |
| (text editing) | arrows, home/end, pgup/pgdn, undo/redo — from `edtui` |
| (Phase 2) F4 or Ctrl-G | Hand current buffer to `$EDITOR`, re-import on return |

*(`$EDITOR` handoff uses a non-Ctrl-E key to avoid clashing with Export.)*

### 5.3 Inviting touches
Markdown syntax highlighting in the source pane (headings colored, bold/italic
styled, quotes/lists/code dimmed), live preview, soft-wrap, themeable colors,
always-visible key hints, and **mouse support** (crossterm: click to place cursor,
click a tree entry to open).

---

## 6. Data flow

- **Open folder:** `vaultscan::scan(root)` → tree. Persist `root` to config.
- **Open file:** `fsatomic::read_to_string(path)` → load into the `edtui` buffer; mark
  clean; record path + format.
- **Edit:** keystroke → `edtui` updates buffer → mark dirty → status bar +
  (throttled) preview refresh.
- **Save:** serialize buffer to `String` (it *is* the markdown, verbatim) →
  `fsatomic::atomic_write(path, bytes)` → mark clean. Byte-exact.
- **Preview:** on change (throttled ~100 ms) render buffer via the in-crate renderer into the
  preview pane. Read-only; never feeds back into the buffer.
- **Delete (Phase 2):** confirm → `trashbin::move_to_trash(root, path)`; a trash
  view lists entries and calls `trashbin::restore`.
- **Export (Phase 2 RTF):** `mdrtf::to_rtf(buffer)` → `fsatomic::atomic_write`.

---

## 7. Data safety (§3) — how each rule holds

1. **Atomic saves (§3.1):** reuse `fsatomic::atomic_write` verbatim — the same
   audited temp+fsync+rename. Identical guarantee.
2. **Lossless round-trip (§3.2):** *stronger than desktop.* The buffer is the
   markdown; save writes it byte-for-byte; no WYSIWYG conversion, so no diverging
   representation and no normalization. The preview is a one-way view.
3. **Untrusted files (§3.3):** a terminal has no DOM/script engine, so hostile
   HTML embedded in a `.md` is inert as displayed text, and the in-crate renderer renders
   markdown to styled text without executing anything. **The one live concern is
   HTML export:** exported HTML is opened later in a browser and therefore must be
   sanitized (§3.3) — but DOMPurify lives only in the TS front-end.
   **Resolution:** ship **RTF export first** (`mdrtf` is inert, all-Rust, needs no
   sanitizer, §7 of CLAUDE.md); **defer HTML export to Phase 3**, gated on adding
   the vetted Rust sanitizer `ammonia` so the render→**sanitize**→write chain
   holds in Rust. Toril-TUI never writes unsanitized HTML.

**Unsaved-changes guard:** quitting or closing a dirty buffer prompts for
confirmation (mirrors the desktop close guard). A crash-recovery journal (like
`autosave.ts`) is a Phase-3 nicety, not required for MVP.

---

## 8. Testing & gates

- **Pure units** unit-tested headlessly: keymap resolution, highlight spans, tree
  flatten/select, search offsets, dirty tracking, config serde.
- **Rendering** tested deterministically with ratatui's `TestBackend` (renders
  frames to an in-memory buffer — no real terminal), snapshot-asserting layouts.
- **`vault.rs`** bridges are thin; the shared crates keep their own existing tests.
- **`cargo test -p toril-tui`** joins the everywhere-runnable gates (no webview).
- **On-device manual runs are possible in this environment** (unlike the GUI) — a
  genuine verification advantage.
- `cargo fmt` + `cargo clippy` clean before commit (§10).

---

## 9. Phasing

### Phase 1 — MVP (the fallback that's already nice) — *this spec's target*
Open folder + file tree; open / edit / save a **single** buffer; atomic saves;
dirty-quit guard; markdown **syntax-highlighted** source; **live-preview** toggle
(in-crate renderer); status bar (word/char/reading-time/Ln-Col); theme (light/dark); core
keybindings via the central keymap; panic-safe terminal restore; optional launch
path argument.

**MVP acceptance criteria**
- Launch `toril-tui [path]`; if `path` is a folder it loads as the vault, if a
  file it opens it, if omitted it starts empty with a hint.
- Browse the tree, open a `.md`, edit it, `Ctrl-S` saves **byte-for-byte** via
  `fsatomic`; reopening shows the exact bytes.
- Preview pane renders the live buffer and toggles cleanly.
- Quitting with unsaved changes prompts; declining keeps the session.
- Runs and its tests pass on a box with no webview.
- `cargo fmt`/`clippy` clean; `cargo test -p toril-tui` green.

### Phase 2
Multi-file tabs; in-document find; trash (delete/restore); **RTF export**;
`$EDITOR` handoff; mouse support.

### Phase 3
**HTML export** (+`ammonia` sanitizer); find-in-files (a `vaultscan` sibling
scanner); outline panel; shared `session.json` with the desktop app; crash-
recovery journal.

---

## 10. Open questions / future

- **Shared session with desktop:** the desktop stores session in Tauri's
  `app_config_dir`; the TUI uses a `dirs` config path. Unifying `session.json` so
  last-folder/open-files carry across front-ends is a Phase-3 nicety with format-
  coupling risk — decide when Phase 3 is scoped.
- **`.html` files:** the desktop treats HTML as a first-class editable format. In
  the TUI, `.html` would be edited as **source text** (no schema round-trip),
  which is safe; whether to preview-render it is a Phase-2+ question.
- **Config-store reuse:** Phase 3 could share a `config_store` helper with the
  desktop app (CODE_QUALITY.md R2) rather than duplicate JSON read/write.
