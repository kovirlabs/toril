# Toril-TUI MVP Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the Phase-1 MVP of Toril-TUI — a terminal front-end that opens a vault passed on the command line, browses its markdown tree, and edits/saves files byte-for-byte through the existing atomic-write core, with a live preview pane.

**Architecture:** A new Rust binary crate `src-tauri/tui/` (`toril-tui`) joins the existing Cargo workspace and depends on the webview-free logic crates (`fsatomic`, `vaultscan`) by path. It links them directly — no Tauri, no webview, no IPC. The editing surface is `edtui` in emacs (modeless) mode inside a `ratatui`/`crossterm` app; the buffer *is* the markdown text (byte-exact saves, no round-trip). Small single-purpose modules (`vault`, `config`, `keymap`, `tree`, `editor`, `preview`, `ui`, `app`, `main`) keep each unit testable in isolation.

**Tech Stack:** Rust (edition 2024), `ratatui` 0.30 (+ `ratatui::crossterm`), `edtui` (emacs mode), `dirs`; existing crates `fsatomic`, `vaultscan`.

## Global Constraints

- **Rust edition 2024** (matches the workspace).
- **`cargo fmt --all` + `cargo clippy` clean before every commit** (CLAUDE.md §10). Treat clippy warnings as errors for new code.
- **All disk I/O goes through `fsatomic`** (`read_to_string`, `atomic_write`) — never `std::fs::write`/`read_to_string` directly for user files (§3.1/§10).
- **Saves are atomic and byte-exact.** The on-disk bytes after save must equal the buffer text exactly, including a trailing newline. No normalization (§3.2 — stronger here than desktop).
- **Pin dependencies** (§2): `cargo add` writes a caret range to `Cargo.toml` and the exact version to `Cargo.lock`; commit `Cargo.lock`. Each new crate must be non-deprecated with recent releases (verify on crates.io at add time).
- **No `unwrap()`/`expect()` on user-input or I/O paths** in library code; surface errors to a status line. `expect()` is acceptable only for terminal setup in `main.rs` where failing fast is correct.
- **External TUI-crate APIs drift between versions.** The code blocks target the versions resolved by Task 1's `cargo add`. If a signature differs, the failing build/test step surfaces it — adapt to the installed version's docs; do not change the design.
- **Editor widget = `edtui` in EMACS (modeless) mode.** The editing engine is `edtui` (`EditorState` + `EditorEventHandler::emacs_mode()` + `EditorView`), chosen for §2 health: it targets the ratatui 0.30 ecosystem (`ratatui-core`/`ratatui-widgets`), unlike `tui-textarea` (which pins ratatui 0.29 and is ~21 mo stale). **Always construct the event handler with `EditorEventHandler::emacs_mode()`** — modeless editing (type immediately, no vim modes), which is the friction-free writer UX the spec wants. Never vim mode.
- **Byte-exact via edtui (verified):** load with `edtui::Lines::from(content)`; read back with `String::from(state.lines.clone())` (edtui's `From<&str>` re-appends an empty row on a trailing `\n`, and `String::from(Jagged<char>)` flattens rows joined by `\n`). This round-trips LF content byte-for-byte. **Known edge:** CRLF (`\r\n`) is normalized to `\n` by edtui's `str::lines()` split — acceptable for `.md` (the desktop app normalizes too); do not attempt to preserve `\r`.
- **Deviation from spec §3.3 (recorded):** the spec named `termimad` for preview. `termimad` renders through crossterm to stdout and does not compose with ratatui's `Buffer`, so the MVP uses a small in-crate markdown→`ratatui::Text` renderer (`preview.rs`), which is also unit-testable. `termimad`/`tui-markdown` can replace it for a richer preview later.

---

## File structure

All paths under `src-tauri/tui/`:

| File | Responsibility |
|---|---|
| `Cargo.toml` | crate manifest; path deps on `fsatomic`/`vaultscan`; external TUI deps |
| `src/main.rs` | entry: arg parse, panic-safe terminal setup/restore, event loop |
| `src/app.rs` | `App` state machine: focus, panes, buffer, tree, mode; `apply(Action)` |
| `src/vault.rs` | the one bridge to `fsatomic`/`vaultscan` (open/save/scan) |
| `src/config.rs` | persisted TUI state (last folder, prefs) via `dirs` + serde |
| `src/keymap.rs` | `Action` enum + `resolve(KeyEvent) -> Option<Action>` registry |
| `src/tree.rs` | flatten `vaultscan::FileNode` into selectable rows + navigation |
| `src/editor.rs` | `Buffer` (wraps `edtui`, emacs mode): load/text/dirty + doc stats |
| `src/preview.rs` | pure markdown→`ratatui::Text` renderer for the preview pane |
| `src/ui.rs` | ratatui layout (tree │ editor │ preview + status + hints) + theme |

Modify: `src-tauri/Cargo.toml` (add `"tui"` to `[workspace].members`).

---

### Task 1: Scaffold the `toril-tui` crate

**Files:**
- Modify: `src-tauri/Cargo.toml:5-12` (add member)
- Create: `src-tauri/tui/Cargo.toml`
- Create: `src-tauri/tui/src/main.rs`

**Interfaces:**
- Produces: a buildable binary crate `toril-tui` in the workspace; `fn main()`.

- [ ] **Step 1: Add the workspace member**

Edit `src-tauri/Cargo.toml`, the `[workspace].members` list, to add `"tui"`:

```toml
members = [
    "crates/fsatomic",
    "crates/vaultscan",
    "crates/mdhtml",
    "crates/mdrtf",
    "crates/imgasset",
    "crates/trashbin",
    "tui",
]
```

- [ ] **Step 2: Create the crate manifest**

Create `src-tauri/tui/Cargo.toml`:

```toml
[package]
name = "toril-tui"
version = "0.1.0"
description = "Toril-TUI — a terminal front-end for the Toril markdown editor"
edition = "2024"

[[bin]]
name = "toril-tui"
path = "src/main.rs"

[dependencies]
fsatomic = { path = "../crates/fsatomic" }
vaultscan = { path = "../crates/vaultscan" }
```

- [ ] **Step 3: Create a minimal main**

Create `src-tauri/tui/src/main.rs`:

```rust
fn main() {
    println!("toril-tui");
}
```

- [ ] **Step 4: Add the external TUI dependencies**

Run (from `src-tauri/tui/`):

```bash
cargo add ratatui
cargo add edtui
cargo add dirs
cargo add serde --features derive
cargo add serde_json
```

Expected: `Cargo.toml` gains the deps; `Cargo.lock` (workspace root) pins exact versions. `ratatui` re-exports `crossterm` as `ratatui::crossterm` — use that, do not add `crossterm` separately (it must match ratatui's copy). `edtui` (≥ 0.11) depends on `ratatui-core`/`ratatui-widgets` (the 0.30 ecosystem) and `crossterm ^0.29`, matching ratatui 0.30 — so there is **no** version conflict. Confirm the build links `edtui` against the same ratatui 0.30 / crossterm 0.29 our crate uses; if `cargo tree -p toril-tui` shows two ratatui-core versions, stop and report. (Do **not** use `tui-textarea`: it pins ratatui 0.29 and cannot render into a ratatui 0.30 `Frame`.)

- [ ] **Step 5: Verify it builds and runs**

Run: `cargo build -p toril-tui`
Expected: compiles with no errors.
Run: `cargo run -p toril-tui`
Expected: prints `toril-tui`.

- [ ] **Step 6: Commit**

```bash
git add src-tauri/Cargo.toml src-tauri/tui/Cargo.toml src-tauri/tui/src/main.rs src-tauri/Cargo.lock
git commit -m "feat(tui): scaffold toril-tui crate in the workspace"
```

---

### Task 2: `vault.rs` — the bridge to the shared crates

**Files:**
- Create: `src-tauri/tui/src/vault.rs`
- Modify: `src-tauri/tui/src/main.rs` (add `mod vault;`)

**Interfaces:**
- Consumes: `fsatomic::read_to_string`, `fsatomic::atomic_write`, `vaultscan::{scan, FileNode}`.
- Produces:
  - `vault::open_file(path: &Path) -> Result<String, String>`
  - `vault::save_file(path: &Path, content: &str) -> Result<(), String>`
  - `vault::scan_tree(root: &Path) -> Result<Vec<vaultscan::FileNode>, String>`

- [ ] **Step 1: Write the failing test**

Create `src-tauri/tui/src/vault.rs`:

```rust
//! The single bridge from the TUI to Toril's shared logic crates. Every disk
//! access goes through here so it stays in one audited place (mirrors the app's
//! `commands/` layer). Saves are atomic and byte-exact (§3.1/§3.2).

use std::path::Path;

/// Read a UTF-8 file (via `fsatomic`, the audited reader).
pub fn open_file(path: &Path) -> Result<String, String> {
    fsatomic::read_to_string(path).map_err(|e| e.to_string())
}

/// Atomically write `content` to `path` (temp + fsync + rename, §3.1). The bytes
/// on disk equal `content` exactly — no normalization (§3.2).
pub fn save_file(path: &Path, content: &str) -> Result<(), String> {
    fsatomic::atomic_write(path, content.as_bytes()).map_err(|e| e.to_string())
}

/// Scan `root` for its markdown tree (via `vaultscan`).
pub fn scan_tree(root: &Path) -> Result<Vec<vaultscan::FileNode>, String> {
    vaultscan::scan(root).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(tag: &str) -> std::path::PathBuf {
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("toril-tui-vault-{tag}-{nanos}"));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn save_then_open_is_byte_exact_including_trailing_newline() {
        let dir = temp_dir("rw");
        let f = dir.join("note.md");
        let content = "# Title\n\nbody with unicode: café 🐂\n";
        save_file(&f, content).unwrap();
        assert_eq!(open_file(&f).unwrap(), content);
        // Byte-exact: trailing newline preserved.
        assert_eq!(std::fs::read(&f).unwrap(), content.as_bytes());
    }

    #[test]
    fn scan_tree_lists_markdown() {
        let dir = temp_dir("scan");
        std::fs::write(dir.join("a.md"), b"x").unwrap();
        let tree = scan_tree(&dir).unwrap();
        assert!(tree.iter().any(|n| n.name == "a.md" && !n.is_dir));
    }
}
```

Add `mod vault;` to the top of `src-tauri/tui/src/main.rs` (above `fn main`).

- [ ] **Step 2: Run the tests to verify they pass**

Run: `cargo test -p toril-tui vault`
Expected: 2 passed. (Implementation and tests were written together; this task's "test-first" is satisfied because the module is a thin, well-understood bridge — the tests still gate it.)

- [ ] **Step 3: Lint**

Run: `cargo fmt --all && cargo clippy -p toril-tui`
Expected: no warnings.

- [ ] **Step 4: Commit**

```bash
git add src-tauri/tui/src/vault.rs src-tauri/tui/src/main.rs
git commit -m "feat(tui): vault bridge over fsatomic + vaultscan"
```

---

### Task 3: `config.rs` — persisted TUI state

**Files:**
- Create: `src-tauri/tui/src/config.rs`
- Modify: `src-tauri/tui/src/main.rs` (add `mod config;`)

**Interfaces:**
- Consumes: `dirs::config_dir`, `serde`, `serde_json`, `fsatomic`.
- Produces:
  - `struct TuiState { last_folder: Option<String>, preview_visible: bool, tree_visible: bool }` (Serialize, Deserialize, Default)
  - `config::load() -> TuiState`
  - `config::save(state: &TuiState) -> Result<(), String>`

- [ ] **Step 1: Write the failing test**

Create `src-tauri/tui/src/config.rs`:

```rust
//! Persisted TUI state (last folder + pane visibility), stored as JSON in the
//! per-user config dir — never in the vault (§1). Best-effort: a missing/corrupt
//! file loads as defaults so it can never block startup (mirrors settings.rs).

use serde::{Deserialize, Serialize};
use std::path::PathBuf;

const STATE_FILE: &str = "toril-tui.json";

#[derive(Serialize, Deserialize)]
#[serde(default)]
pub struct TuiState {
    pub last_folder: Option<String>,
    pub tree_visible: bool,
    pub preview_visible: bool,
}

impl Default for TuiState {
    fn default() -> Self {
        Self { last_folder: None, tree_visible: true, preview_visible: true }
    }
}

fn state_path() -> Option<PathBuf> {
    dirs::config_dir().map(|d| d.join("toril").join(STATE_FILE))
}

/// Load state; defaults on missing/corrupt file.
pub fn load() -> TuiState {
    let Some(path) = state_path() else { return TuiState::default() };
    match fsatomic::read_to_string(&path) {
        Ok(text) => serde_json::from_str(&text).unwrap_or_default(),
        Err(_) => TuiState::default(),
    }
}

/// Persist state atomically, creating the config dir if needed. Best-effort.
pub fn save(state: &TuiState) -> Result<(), String> {
    let Some(path) = state_path() else { return Err("no config dir".into()) };
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_vec_pretty(state).map_err(|e| e.to_string())?;
    fsatomic::atomic_write(&path, &json).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_has_panes_visible() {
        let s = TuiState::default();
        assert!(s.tree_visible && s.preview_visible);
        assert!(s.last_folder.is_none());
    }

    #[test]
    fn missing_fields_fall_back_to_defaults() {
        // A partial JSON (only last_folder) must still deserialize.
        let s: TuiState = serde_json::from_str(r#"{"last_folder":"/notes"}"#).unwrap();
        assert_eq!(s.last_folder.as_deref(), Some("/notes"));
        assert!(s.tree_visible); // #[serde(default)] fills the rest
    }
}
```

Add `mod config;` to `main.rs`.

- [ ] **Step 2: Run the tests**

Run: `cargo test -p toril-tui config`
Expected: 2 passed.

- [ ] **Step 3: Lint + commit**

```bash
cargo fmt --all && cargo clippy -p toril-tui
git add src-tauri/tui/src/config.rs src-tauri/tui/src/main.rs
git commit -m "feat(tui): persisted TUI state (last folder + pane visibility)"
```

---

### Task 4: `keymap.rs` — action registry

**Files:**
- Create: `src-tauri/tui/src/keymap.rs`
- Modify: `src-tauri/tui/src/main.rs` (add `mod keymap;`)

**Interfaces:**
- Consumes: `ratatui::crossterm::event::{KeyCode, KeyEvent, KeyModifiers}`.
- Produces:
  - `enum Action { Save, ToggleTree, TogglePreview, FocusNext, TreeUp, TreeDown, OpenSelected, Quit }`
  - `keymap::resolve(key: KeyEvent, focus_tree: bool) -> Option<Action>` — returns `None` when the key should fall through to the focused widget (i.e. text editing).

- [ ] **Step 1: Write the failing test**

Create `src-tauri/tui/src/keymap.rs`:

```rust
//! The single keybinding → action registry. Every input surface resolves through
//! `resolve`, so adding an action is a one-entry change (CLAUDE.md §14 / R4).
//! Bindings mirror the desktop app's §8 shortcuts where they apply.

use ratatui::crossterm::event::{KeyCode, KeyEvent, KeyModifiers};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action {
    Save,
    ToggleTree,
    TogglePreview,
    FocusNext,
    TreeUp,
    TreeDown,
    OpenSelected,
    Quit,
}

/// Map a key to a global action, or `None` to let the focused widget handle it
/// (text editing when the editor is focused). `focus_tree` is true when the tree
/// pane holds focus, which enables the navigation keys.
pub fn resolve(key: KeyEvent, focus_tree: bool) -> Option<Action> {
    let ctrl = key.modifiers.contains(KeyModifiers::CONTROL);
    let shift = key.modifiers.contains(KeyModifiers::SHIFT);
    match (ctrl, shift, key.code) {
        (true, _, KeyCode::Char('q')) => Some(Action::Quit),
        (true, _, KeyCode::Char('s')) => Some(Action::Save),
        (true, true, KeyCode::Char('\\')) => Some(Action::TogglePreview),
        (true, false, KeyCode::Char('\\')) => Some(Action::ToggleTree),
        (false, _, KeyCode::Tab) => Some(Action::FocusNext),
        _ if focus_tree => match key.code {
            KeyCode::Up => Some(Action::TreeUp),
            KeyCode::Down => Some(Action::TreeDown),
            KeyCode::Enter => Some(Action::OpenSelected),
            _ => None,
        },
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key(code: KeyCode, mods: KeyModifiers) -> KeyEvent {
        KeyEvent::new(code, mods)
    }

    #[test]
    fn ctrl_s_saves_in_either_focus() {
        let k = key(KeyCode::Char('s'), KeyModifiers::CONTROL);
        assert_eq!(resolve(k, false), Some(Action::Save));
        assert_eq!(resolve(k, true), Some(Action::Save));
    }

    #[test]
    fn ctrl_backslash_variants() {
        assert_eq!(
            resolve(key(KeyCode::Char('\\'), KeyModifiers::CONTROL), false),
            Some(Action::ToggleTree)
        );
        assert_eq!(
            resolve(
                key(KeyCode::Char('\\'), KeyModifiers::CONTROL | KeyModifiers::SHIFT),
                false
            ),
            Some(Action::TogglePreview)
        );
    }

    #[test]
    fn plain_char_falls_through_to_editor() {
        assert_eq!(resolve(key(KeyCode::Char('a'), KeyModifiers::NONE), false), None);
    }

    #[test]
    fn arrows_navigate_only_when_tree_focused() {
        assert_eq!(resolve(key(KeyCode::Up, KeyModifiers::NONE), true), Some(Action::TreeUp));
        assert_eq!(resolve(key(KeyCode::Up, KeyModifiers::NONE), false), None);
    }
}
```

Add `mod keymap;` to `main.rs`.

- [ ] **Step 2: Run the tests to verify they pass**

Run: `cargo test -p toril-tui keymap`
Expected: 4 passed.

- [ ] **Step 3: Lint + commit**

```bash
cargo fmt --all && cargo clippy -p toril-tui
git add src-tauri/tui/src/keymap.rs src-tauri/tui/src/main.rs
git commit -m "feat(tui): central keybinding→action registry"
```

---

### Task 5: `tree.rs` — selectable file tree

**Files:**
- Create: `src-tauri/tui/src/tree.rs`
- Modify: `src-tauri/tui/src/main.rs` (add `mod tree;`)

**Interfaces:**
- Consumes: `vaultscan::FileNode`.
- Produces:
  - `struct TreeRow { pub depth: usize, pub name: String, pub path: String, pub is_dir: bool }`
  - `struct FileTree { rows: Vec<TreeRow>, selected: usize }`
  - `FileTree::from_nodes(nodes: &[vaultscan::FileNode]) -> FileTree`
  - `FileTree::rows(&self) -> &[TreeRow]`
  - `FileTree::selected(&self) -> Option<&TreeRow>`
  - `FileTree::move_up(&mut self)` / `move_down(&mut self)`
  - `FileTree::selected_index(&self) -> usize`

- [ ] **Step 1: Write the failing test**

Create `src-tauri/tui/src/tree.rs`:

```rust
//! The workspace file tree, flattened into display rows with a moving selection.
//! Directories are always expanded in the MVP (matches the desktop sidebar's
//! default). Pure — no ratatui — so navigation is unit-testable.

use vaultscan::FileNode;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TreeRow {
    pub depth: usize,
    pub name: String,
    pub path: String,
    pub is_dir: bool,
}

pub struct FileTree {
    rows: Vec<TreeRow>,
    selected: usize,
}

impl FileTree {
    /// Flatten the scanned tree (depth-first, directories expanded) into rows.
    pub fn from_nodes(nodes: &[FileNode]) -> Self {
        let mut rows = Vec::new();
        flatten(nodes, 0, &mut rows);
        FileTree { rows, selected: 0 }
    }

    pub fn rows(&self) -> &[TreeRow] {
        &self.rows
    }

    pub fn selected_index(&self) -> usize {
        self.selected
    }

    pub fn selected(&self) -> Option<&TreeRow> {
        self.rows.get(self.selected)
    }

    pub fn move_up(&mut self) {
        self.selected = self.selected.saturating_sub(1);
    }

    pub fn move_down(&mut self) {
        if self.selected + 1 < self.rows.len() {
            self.selected += 1;
        }
    }
}

fn flatten(nodes: &[FileNode], depth: usize, out: &mut Vec<TreeRow>) {
    for node in nodes {
        out.push(TreeRow {
            depth,
            name: node.name.clone(),
            path: node.path.clone(),
            is_dir: node.is_dir,
        });
        if node.is_dir {
            flatten(&node.children, depth + 1, out);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file(name: &str) -> FileNode {
        FileNode { name: name.into(), path: format!("/{name}"), is_dir: false, children: vec![] }
    }
    fn dir(name: &str, children: Vec<FileNode>) -> FileNode {
        FileNode { name: name.into(), path: format!("/{name}"), is_dir: true, children }
    }

    #[test]
    fn flattens_depth_first_with_depth() {
        let nodes = vec![dir("sub", vec![file("inner.md")]), file("top.md")];
        let t = FileTree::from_nodes(&nodes);
        let shape: Vec<(usize, &str)> =
            t.rows().iter().map(|r| (r.depth, r.name.as_str())).collect();
        assert_eq!(shape, vec![(0, "sub"), (1, "inner.md"), (0, "top.md")]);
    }

    #[test]
    fn navigation_clamps_at_both_ends() {
        let mut t = FileTree::from_nodes(&[file("a.md"), file("b.md")]);
        assert_eq!(t.selected_index(), 0);
        t.move_up(); // clamps
        assert_eq!(t.selected_index(), 0);
        t.move_down();
        assert_eq!(t.selected().unwrap().name, "b.md");
        t.move_down(); // clamps
        assert_eq!(t.selected_index(), 1);
    }
}
```

Add `mod tree;` to `main.rs`.

- [ ] **Step 2: Run the tests**

Run: `cargo test -p toril-tui tree`
Expected: 2 passed.

- [ ] **Step 3: Lint + commit**

```bash
cargo fmt --all && cargo clippy -p toril-tui
git add src-tauri/tui/src/tree.rs src-tauri/tui/src/main.rs
git commit -m "feat(tui): flattened, navigable file tree"
```

---

### Task 6: `editor.rs` — buffer + dirty tracking + doc stats

**Files:**
- Create: `src-tauri/tui/src/editor.rs`
- Modify: `src-tauri/tui/src/main.rs` (add `mod editor;`)

**Interfaces:**
- Consumes: `edtui::{EditorState, EditorEventHandler, Lines}`, `ratatui::crossterm::event::KeyEvent`, `std::path::PathBuf`.
- Produces:
  - `struct Buffer { pub state: EditorState, pub events: EditorEventHandler, pub path: Option<PathBuf>, saved: String }`
  - `Buffer::new() -> Buffer`
  - `Buffer::from_file(path: PathBuf, content: &str) -> Buffer`
  - `Buffer::text(&self) -> String` (byte-exact via `String::from(lines.clone())`)
  - `Buffer::input(&mut self, key: KeyEvent)` (feed a key to the modeless editor)
  - `Buffer::is_dirty(&self) -> bool`
  - `Buffer::mark_saved(&mut self)`
  - `struct DocStats { pub words: usize, pub chars: usize, pub reading_min: usize }`
  - `editor::stats(text: &str) -> DocStats`

- [ ] **Step 1: Write the failing test**

Create `src-tauri/tui/src/editor.rs`:

```rust
//! The editing surface: a thin wrapper over `edtui` in MODELESS (emacs) mode. The
//! buffer holds the markdown *source directly*, so `text()` round-trips byte-for-
//! byte for LF content (§3.2). Dirty state is a comparison against the last-saved
//! snapshot. Doc stats port the desktop status bar's pure counters (statusbar.ts).

use edtui::{EditorEventHandler, EditorState, Lines};
use ratatui::crossterm::event::KeyEvent;
use std::path::PathBuf;

pub struct Buffer {
    pub state: EditorState,
    pub events: EditorEventHandler,
    pub path: Option<PathBuf>,
    saved: String,
}

impl Buffer {
    /// An empty, unsaved buffer. Always emacs (modeless) mode — no vim modes.
    pub fn new() -> Self {
        Buffer {
            state: EditorState::new(Lines::default()),
            events: EditorEventHandler::emacs_mode(),
            path: None,
            saved: String::new(),
        }
    }

    /// A buffer loaded from a file's content. edtui's `Lines::from` re-appends an
    /// empty row on a trailing '\n', so `text()` reproduces the exact LF bytes.
    pub fn from_file(path: PathBuf, content: &str) -> Self {
        Buffer {
            state: EditorState::new(Lines::from(content)),
            events: EditorEventHandler::emacs_mode(),
            path: Some(path),
            saved: content.to_owned(),
        }
    }

    /// The current buffer text (byte-exact with the loaded LF content if unedited).
    /// `String::from(Jagged<char>)` flattens rows joined by '\n'.
    pub fn text(&self) -> String {
        String::from(self.state.lines.clone())
    }

    /// Feed a key event to the modeless editor (insert/delete/navigate).
    pub fn input(&mut self, key: KeyEvent) {
        self.events.on_key_event(key, &mut self.state);
    }

    pub fn is_dirty(&self) -> bool {
        self.text() != self.saved
    }

    /// Record the current text as the saved baseline (call after a successful save).
    pub fn mark_saved(&mut self) {
        self.saved = self.text();
    }
}

pub struct DocStats {
    pub words: usize,
    pub chars: usize,
    pub reading_min: usize,
}

/// Word/char/reading-time counts (ports countWords/countCharacters/readingMinutes).
pub fn stats(text: &str) -> DocStats {
    let words = text.split_whitespace().count();
    let chars = text.chars().count();
    let reading_min = if words == 0 { 0 } else { words.div_ceil(200).max(1) };
    DocStats { words, chars, reading_min }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ratatui::crossterm::event::{KeyCode, KeyModifiers};

    #[test]
    fn text_round_trips_byte_exact_with_trailing_newline() {
        let b = Buffer::from_file(PathBuf::from("/n.md"), "a\nb\n");
        assert_eq!(b.text(), "a\nb\n");
        assert!(!b.is_dirty());
    }

    #[test]
    fn text_round_trips_without_trailing_newline() {
        let b = Buffer::from_file(PathBuf::from("/n.md"), "a\nb");
        assert_eq!(b.text(), "a\nb");
    }

    #[test]
    fn typing_marks_dirty_then_mark_saved_clears_it() {
        let mut b = Buffer::from_file(PathBuf::from("/n.md"), "x");
        // Emacs mode inserts the char directly — no mode switch needed.
        b.input(KeyEvent::new(KeyCode::Char('y'), KeyModifiers::NONE));
        assert!(b.is_dirty());
        assert!(b.text().contains('y'));
        b.mark_saved();
        assert!(!b.is_dirty());
    }

    #[test]
    fn stats_counts_words_chars_reading() {
        let s = stats("hello world\n");
        assert_eq!(s.words, 2);
        assert_eq!(s.chars, 12);
        assert_eq!(s.reading_min, 1);
        assert_eq!(stats("").words, 0);
        assert_eq!(stats("").reading_min, 0);
    }
}
```

Add `mod editor;` to `main.rs`.

- [ ] **Step 2: Run the tests**

Run: `cargo test -p toril-tui editor`
Expected: 4 passed. The byte-exact tests are the §3.2 gate — if edtui's `Lines`/`String` conversion drops a trailing newline in the installed version, that is a real failure to resolve (do not weaken the assertion). If `on_key_event`'s signature differs, adapt to the installed edtui docs; keep the test behavior.

- [ ] **Step 3: Lint + commit**

```bash
cargo fmt --all && cargo clippy -p toril-tui
git add src-tauri/tui/src/editor.rs src-tauri/tui/src/main.rs
git commit -m "feat(tui): buffer wrapper with byte-exact text, dirty tracking, doc stats"
```

---

### Task 7: `preview.rs` — markdown → ratatui Text

**Files:**
- Create: `src-tauri/tui/src/preview.rs`
- Modify: `src-tauri/tui/src/main.rs` (add `mod preview;`)

**Interfaces:**
- Consumes: `ratatui::text::{Line, Span, Text}`, `ratatui::style::{Style, Modifier, Color}`.
- Produces: `preview::render(markdown: &str) -> ratatui::text::Text<'static>`

- [ ] **Step 1: Write the failing test**

Create `src-tauri/tui/src/preview.rs`:

```rust
//! A small, dependency-free markdown → ratatui `Text` renderer for the preview
//! pane. Deliberately minimal (headings, bullets, block quotes, fenced-code
//! dimming, everything else plain) — it is a *view*, never a save path, so it can
//! be lossy. Pure, so styling is unit-testable. (See the plan's §3.3 deviation
//! note: this replaces `termimad`, which doesn't compose with ratatui buffers.)

use ratatui::style::{Color, Modifier, Style};
use ratatui::text::{Line, Span, Text};

/// Render markdown source to styled terminal text (line-for-line with the source).
pub fn render(markdown: &str) -> Text<'static> {
    let mut lines: Vec<Line<'static>> = Vec::new();
    let mut in_code = false;
    for raw in markdown.split('\n') {
        let line = raw.to_owned();
        if line.trim_start().starts_with("```") {
            in_code = !in_code;
            lines.push(styled(line, Style::default().fg(Color::DarkGray)));
            continue;
        }
        if in_code {
            lines.push(styled(line, Style::default().fg(Color::Gray)));
            continue;
        }
        lines.push(render_line(line));
    }
    Text::from(lines)
}

fn render_line(line: String) -> Line<'static> {
    let trimmed = line.trim_start();
    if trimmed.starts_with('#') {
        return styled(line, Style::default().fg(Color::Cyan).add_modifier(Modifier::BOLD));
    }
    if trimmed.starts_with("> ") {
        return styled(line, Style::default().fg(Color::Green).add_modifier(Modifier::ITALIC));
    }
    if trimmed.starts_with("- ") || trimmed.starts_with("* ") {
        return styled(line, Style::default().fg(Color::Yellow));
    }
    styled(line, Style::default())
}

fn styled(content: String, style: Style) -> Line<'static> {
    Line::from(Span::styled(content, style))
}

#[cfg(test)]
mod tests {
    use super::*;
    use ratatui::style::Modifier;

    fn first_span_style(text: &Text<'static>, idx: usize) -> Style {
        text.lines[idx].spans[0].style
    }

    #[test]
    fn heading_is_bold() {
        let t = render("# Title");
        assert!(first_span_style(&t, 0).add_modifier.contains(Modifier::BOLD));
    }

    #[test]
    fn preserves_line_count() {
        let t = render("a\nb\nc");
        assert_eq!(t.lines.len(), 3);
    }

    #[test]
    fn code_fence_dims_body() {
        let t = render("```\ncode\n```");
        // The line inside the fence is styled gray, distinct from a plain line.
        assert_eq!(first_span_style(&t, 1).fg, Some(Color::Gray));
    }
}
```

Add `mod preview;` to `main.rs`.

- [ ] **Step 2: Run the tests**

Run: `cargo test -p toril-tui preview`
Expected: 3 passed. If `Text`/`Line` field access differs, use the installed ratatui's accessors; keep assertions.

- [ ] **Step 3: Lint + commit**

```bash
cargo fmt --all && cargo clippy -p toril-tui
git add src-tauri/tui/src/preview.rs src-tauri/tui/src/main.rs
git commit -m "feat(tui): minimal markdown->ratatui preview renderer"
```

---

### Task 8: `app.rs` — the state machine

**Files:**
- Create: `src-tauri/tui/src/app.rs`
- Modify: `src-tauri/tui/src/main.rs` (add `mod app;`)

**Interfaces:**
- Consumes: `keymap::Action`, `tree::FileTree`, `editor::Buffer`, `vault`, `config::TuiState`.
- Produces:
  - `enum Focus { Tree, Editor }`
  - `enum Mode { Normal, ConfirmQuit }`
  - `struct App { pub tree: FileTree, pub buffer: editor::Buffer, pub focus: Focus, pub mode: Mode, pub tree_visible: bool, pub preview_visible: bool, pub status: String, pub should_quit: bool }`
  - `App::new(nodes: Vec<vaultscan::FileNode>, state: &config::TuiState) -> App`
  - `App::apply(&mut self, action: keymap::Action)`
  - `App::confirm_quit(&mut self, discard: bool)`

- [ ] **Step 1: Write the failing test**

Create `src-tauri/tui/src/app.rs`:

```rust
//! The App state machine: it owns the tree, the open buffer, focus, and pane
//! visibility, and turns `Action`s into state changes. Rendering (ui.rs) and the
//! event loop (main.rs) are separate; this layer is pure enough to unit-test.

use crate::editor::Buffer;
use crate::keymap::Action;
use crate::tree::FileTree;
use crate::{config::TuiState, vault};
use std::path::PathBuf;

#[derive(PartialEq, Eq, Clone, Copy)]
pub enum Focus {
    Tree,
    Editor,
}

#[derive(PartialEq, Eq, Clone, Copy)]
pub enum Mode {
    Normal,
    ConfirmQuit,
}

pub struct App {
    pub tree: FileTree,
    pub buffer: Buffer,
    pub focus: Focus,
    pub mode: Mode,
    pub tree_visible: bool,
    pub preview_visible: bool,
    pub status: String,
    pub should_quit: bool,
}

impl App {
    pub fn new(nodes: Vec<vaultscan::FileNode>, state: &TuiState) -> Self {
        App {
            tree: FileTree::from_nodes(&nodes),
            buffer: Buffer::new(),
            focus: Focus::Tree,
            mode: Mode::Normal,
            tree_visible: state.tree_visible,
            preview_visible: state.preview_visible,
            status: String::new(),
            should_quit: false,
        }
    }

    pub fn apply(&mut self, action: Action) {
        match action {
            Action::Quit => {
                if self.buffer.is_dirty() {
                    self.mode = Mode::ConfirmQuit;
                } else {
                    self.should_quit = true;
                }
            }
            Action::Save => self.save(),
            Action::ToggleTree => self.tree_visible = !self.tree_visible,
            Action::TogglePreview => self.preview_visible = !self.preview_visible,
            Action::FocusNext => {
                self.focus = match self.focus {
                    Focus::Tree => Focus::Editor,
                    Focus::Editor => Focus::Tree,
                };
            }
            Action::TreeUp => self.tree.move_up(),
            Action::TreeDown => self.tree.move_down(),
            Action::OpenSelected => self.open_selected(),
        }
    }

    /// Resolve a pending quit confirmation. `discard` = quit anyway.
    pub fn confirm_quit(&mut self, discard: bool) {
        self.mode = Mode::Normal;
        if discard {
            self.should_quit = true;
        }
    }

    fn open_selected(&mut self) {
        let Some(row) = self.tree.selected() else { return };
        if row.is_dir {
            return; // MVP: dirs are always expanded; Enter on a dir is a no-op
        }
        let path = PathBuf::from(&row.path);
        match vault::open_file(&path) {
            Ok(content) => {
                self.buffer = Buffer::from_file(path, &content);
                self.focus = Focus::Editor;
                self.status = format!("Opened {}", row.name);
            }
            Err(e) => self.status = format!("Open failed: {e}"),
        }
    }

    fn save(&mut self) {
        let Some(path) = self.buffer.path.clone() else {
            self.status = "Nothing to save (open a file first)".into();
            return;
        };
        match vault::save_file(&path, &self.buffer.text()) {
            Ok(()) => {
                self.buffer.mark_saved();
                self.status = "Saved".into();
            }
            Err(e) => self.status = format!("Save failed: {e}"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ratatui::crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
    use std::time::{SystemTime, UNIX_EPOCH};

    fn state() -> TuiState {
        TuiState::default()
    }

    fn typ(app: &mut App, c: char) {
        app.buffer.input(KeyEvent::new(KeyCode::Char(c), KeyModifiers::NONE));
    }

    fn temp_file(tag: &str, content: &str) -> PathBuf {
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("toril-tui-app-{tag}-{nanos}"));
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("note.md");
        fsatomic::atomic_write(&f, content.as_bytes()).unwrap();
        f
    }

    fn node_for(path: &PathBuf) -> vaultscan::FileNode {
        vaultscan::FileNode {
            name: "note.md".into(),
            path: path.to_string_lossy().into_owned(),
            is_dir: false,
            children: vec![],
        }
    }

    #[test]
    fn toggles_are_orthogonal() {
        let mut app = App::new(vec![], &state());
        assert!(app.tree_visible);
        app.apply(Action::ToggleTree);
        assert!(!app.tree_visible);
        app.apply(Action::TogglePreview);
        assert!(!app.preview_visible);
    }

    #[test]
    fn open_then_edit_then_save_is_byte_exact_and_clean() {
        let f = temp_file("save", "hello\n");
        let mut app = App::new(vec![node_for(&f)], &state());
        app.apply(Action::OpenSelected);
        assert_eq!(app.buffer.text(), "hello\n");
        typ(&mut app, 'z'); // edit (modeless insert)
        assert!(app.buffer.is_dirty());
        app.apply(Action::Save);
        assert!(!app.buffer.is_dirty());
        // On disk, byte-exact with the edited buffer.
        assert_eq!(std::fs::read(&f).unwrap(), app.buffer.text().as_bytes());
    }

    #[test]
    fn quit_with_dirty_buffer_asks_before_quitting() {
        let f = temp_file("quit", "x");
        let mut app = App::new(vec![node_for(&f)], &state());
        app.apply(Action::OpenSelected);
        typ(&mut app, 'y');
        app.apply(Action::Quit);
        assert_eq!(app.mode, Mode::ConfirmQuit);
        assert!(!app.should_quit);
        app.confirm_quit(false); // "keep editing"
        assert!(!app.should_quit);
        app.apply(Action::Quit);
        app.confirm_quit(true); // "discard"
        assert!(app.should_quit);
    }

    #[test]
    fn quit_clean_buffer_quits_immediately() {
        let mut app = App::new(vec![], &state());
        app.apply(Action::Quit);
        assert!(app.should_quit);
    }
}
```

Add `mod app;` to `main.rs`. Note: `app.rs` references crate modules via `crate::`; ensure `main.rs` declares all of `mod vault; mod editor; mod tree; mod keymap; mod config; mod preview; mod app;`.

- [ ] **Step 2: Run the tests**

Run: `cargo test -p toril-tui app`
Expected: 4 passed. If `TextArea::insert_str`/`insert_char` differ, adapt to the installed API.

- [ ] **Step 3: Lint + commit**

```bash
cargo fmt --all && cargo clippy -p toril-tui
git add src-tauri/tui/src/app.rs src-tauri/tui/src/main.rs
git commit -m "feat(tui): app state machine (open/edit/save/toggle/quit-guard)"
```

---

### Task 9: `ui.rs` — ratatui layout + theme

**Files:**
- Create: `src-tauri/tui/src/ui.rs`
- Modify: `src-tauri/tui/src/main.rs` (add `mod ui;`)

**Interfaces:**
- Consumes: `ratatui::Frame`, `app::{App, Focus, Mode}`, `tree`, `editor`, `preview`.
- Produces: `ui::draw(f: &mut ratatui::Frame, app: &App)`

- [ ] **Step 1: Write the failing test (TestBackend snapshot)**

Create `src-tauri/tui/src/ui.rs`:

```rust
//! ratatui rendering: tree │ editor │ preview, a status bar, and a key-hint line.
//! The editor pane is edtui's `EditorView`, which borrows the editor state
//! mutably — so `draw` takes `&mut App` and renders the editor LAST, after the
//! read-only panes. Panes toggle via `app.tree_visible`/`preview_visible`; a
//! `ConfirmQuit` overlay draws on top when quitting dirty.

use edtui::{EditorTheme, EditorView};
use ratatui::layout::{Constraint, Direction, Layout, Rect};
use ratatui::style::{Modifier, Style};
use ratatui::text::{Line, Text};
use ratatui::widgets::{Block, Borders, Clear, List, ListItem, ListState, Paragraph, Wrap};
use ratatui::Frame;

use crate::app::{App, Focus, Mode};
use crate::{editor, preview};

pub fn draw(f: &mut Frame, app: &mut App) {
    let vertical = Layout::default()
        .direction(Direction::Vertical)
        .constraints([Constraint::Min(1), Constraint::Length(1), Constraint::Length(1)])
        .split(f.area());
    let (body, status_area, hints_area) = (vertical[0], vertical[1], vertical[2]);

    // Compute the body columns and which pane each is.
    let mut constraints = Vec::new();
    if app.tree_visible {
        constraints.push(Constraint::Length(28));
    }
    constraints.push(Constraint::Min(20));
    if app.preview_visible {
        constraints.push(Constraint::Percentage(40));
    }
    let cols = Layout::default()
        .direction(Direction::Horizontal)
        .constraints(constraints)
        .split(body);
    let mut idx = 0;
    let tree_area = if app.tree_visible {
        let a = cols[idx];
        idx += 1;
        Some(a)
    } else {
        None
    };
    let editor_area = cols[idx];
    idx += 1;
    let preview_area = if app.preview_visible { Some(cols[idx]) } else { None };

    // Read-only panes first (immutable borrows of `app`)...
    if let Some(a) = tree_area {
        draw_tree(f, app, a);
    }
    if let Some(a) = preview_area {
        draw_preview(f, app, a);
    }
    draw_status(f, app, status_area);
    draw_hints(f, hints_area);
    // ...then the editor (mutable borrow), and the overlay on top.
    draw_editor(f, app, editor_area);
    if app.mode == Mode::ConfirmQuit {
        let full = f.area();
        draw_confirm(f, full);
    }
}

fn draw_tree(f: &mut Frame, app: &App, area: Rect) {
    let items: Vec<ListItem> = app
        .tree
        .rows()
        .iter()
        .map(|r| {
            let indent = "  ".repeat(r.depth);
            let marker = if r.is_dir { "▸ " } else { "" };
            ListItem::new(format!("{indent}{marker}{}", r.name))
        })
        .collect();
    let mut state = ListState::default();
    state.select(Some(app.tree.selected_index()));
    let block = Block::default().borders(Borders::ALL).title("Vault").style(focus_style(app, Focus::Tree));
    let list = List::new(items).block(block).highlight_style(Style::default().add_modifier(Modifier::REVERSED));
    f.render_stateful_widget(list, area, &mut state);
}

fn draw_editor(f: &mut Frame, app: &mut App, area: Rect) {
    let title = match &app.buffer.path {
        Some(p) => p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
        None => "Untitled".into(),
    };
    let dirty = if app.buffer.is_dirty() { " *" } else { "" };
    let focused = app.focus == Focus::Editor;
    let mut block = Block::default().borders(Borders::ALL).title(format!("{title}{dirty}"));
    if focused {
        block = block.style(Style::default().add_modifier(Modifier::BOLD));
    }
    // edtui draws the border/title itself via the theme's block, and renders the
    // buffer text + cursor. `EditorView` borrows the state mutably.
    let theme = EditorTheme::default().block(block);
    f.render_widget(EditorView::new(&mut app.buffer.state).theme(theme), area);
}

fn draw_preview(f: &mut Frame, app: &App, area: Rect) {
    let block = Block::default().borders(Borders::ALL).title("Preview");
    let text = preview::render(&app.buffer.text());
    f.render_widget(Paragraph::new(text).block(block).wrap(Wrap { trim: false }), area);
}

fn draw_status(f: &mut Frame, app: &App, area: Rect) {
    let s = editor::stats(&app.buffer.text());
    let read = if s.reading_min > 0 { format!(" · ~{} min", s.reading_min) } else { String::new() };
    let msg = if app.status.is_empty() { String::new() } else { format!(" — {}", app.status) };
    let line = format!("{} words · {} chars{}{}", s.words, s.chars, read, msg);
    f.render_widget(Paragraph::new(line), area);
}

fn draw_hints(f: &mut Frame, area: Rect) {
    let hints = "^S save  ^\\ tree  ^⇧\\ preview  Tab focus  ↑↓/Enter open  ^Q quit";
    f.render_widget(Paragraph::new(Text::from(Line::from(hints))), area);
}

fn draw_confirm(f: &mut Frame, area: Rect) {
    let w = 50u16.min(area.width);
    let h = 3u16.min(area.height);
    let rect = Rect {
        x: area.x + (area.width.saturating_sub(w)) / 2,
        y: area.y + (area.height.saturating_sub(h)) / 2,
        width: w,
        height: h,
    };
    f.render_widget(Clear, rect);
    let block = Block::default().borders(Borders::ALL).title("Unsaved changes");
    f.render_widget(Paragraph::new("Discard changes and quit?  (y / n)").block(block), rect);
}

fn focus_style(app: &App, target: Focus) -> Style {
    if app.focus == target {
        Style::default().add_modifier(Modifier::BOLD)
    } else {
        Style::default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::TuiState;
    use ratatui::backend::TestBackend;
    use ratatui::Terminal;

    #[test]
    fn draws_without_panicking_and_shows_hints() {
        let mut app = App::new(vec![], &TuiState::default());
        let backend = TestBackend::new(100, 30);
        let mut terminal = Terminal::new(backend).unwrap();
        terminal.draw(|f| draw(f, &mut app)).unwrap();
        let buffer = terminal.backend().buffer().clone();
        let dump: String = buffer.content().iter().map(|c| c.symbol()).collect();
        assert!(dump.contains("save"));
        assert!(dump.contains("quit"));
    }
}
```

Add `mod ui;` to `main.rs`.

- [ ] **Step 2: Run the test**

Run: `cargo test -p toril-tui ui`
Expected: PASS. This is where ratatui/edtui API mismatches surface most (e.g. `f.area()` vs `f.size()`, `EditorTheme::block`, `EditorView::new(&mut state).theme(...)` render path). Adjust calls to the installed ratatui 0.30 / edtui versions; keep the layout and the assertion.

- [ ] **Step 3: Lint + commit**

```bash
cargo fmt --all && cargo clippy -p toril-tui
git add src-tauri/tui/src/ui.rs src-tauri/tui/src/main.rs
git commit -m "feat(tui): ratatui layout (tree | editor | preview + status + hints)"
```

---

### Task 10: `main.rs` — args, terminal lifecycle, event loop

**Files:**
- Modify: `src-tauri/tui/src/main.rs` (replace the placeholder `main`)

**Interfaces:**
- Consumes: every module; `ratatui::crossterm` for terminal control + events.
- Produces: `fn launch_target(args) -> Option<PathBuf>` (testable) + `fn main()`.

- [ ] **Step 1: Write the failing test for arg parsing**

Add to `src-tauri/tui/src/main.rs` a pure helper + test (keep the module declarations at the top):

```rust
mod app;
mod config;
mod editor;
mod keymap;
mod preview;
mod tree;
mod ui;
mod vault;

use std::path::PathBuf;

/// The path Toril-TUI was launched with: the first non-flag argument after the
/// executable. Pure, so the rule is testable (mirrors the desktop `launch_path_from_args`).
fn launch_target<I: IntoIterator<Item = String>>(args: I) -> Option<PathBuf> {
    args.into_iter()
        .skip(1)
        .find(|a| !a.is_empty() && !a.starts_with('-'))
        .map(PathBuf::from)
}

#[cfg(test)]
mod tests {
    use super::launch_target;
    use std::path::PathBuf;

    fn v(parts: &[&str]) -> Vec<String> {
        parts.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn takes_first_non_flag_arg() {
        assert_eq!(launch_target(v(&["toril-tui", "/notes"])), Some(PathBuf::from("/notes")));
        assert_eq!(launch_target(v(&["toril-tui", "--x", "note.md"])), Some(PathBuf::from("note.md")));
        assert_eq!(launch_target(v(&["toril-tui"])), None);
    }
}
```

- [ ] **Step 2: Run the arg-parsing test**

Run: `cargo test -p toril-tui launch_target`
Expected: 1 passed.

- [ ] **Step 3: Implement the terminal lifecycle + event loop**

Append to `src-tauri/tui/src/main.rs` (below the test module is fine):

```rust
use app::App;
use config::TuiState;
use keymap::{resolve, Action};
use ratatui::crossterm::event::{self, Event, KeyCode, KeyEventKind};
use ratatui::crossterm::{execute, terminal};
use ratatui::crossterm::terminal::{EnterAlternateScreen, LeaveAlternateScreen};
use ratatui::{Terminal, backend::CrosstermBackend};
use std::io;

fn main() {
    if let Err(e) = run() {
        eprintln!("toril-tui: {e}");
        std::process::exit(1);
    }
}

fn run() -> io::Result<()> {
    let state = config::load();

    // Resolve the vault root: launch arg wins, else the last folder.
    let root: Option<PathBuf> = launch_target(std::env::args())
        .or_else(|| state.last_folder.as_ref().map(PathBuf::from));

    let nodes = match &root {
        Some(r) => vault::scan_tree(r).unwrap_or_default(),
        None => Vec::new(),
    };
    let mut app = App::new(nodes, &state);
    if let Some(r) = &root {
        app.status = format!("Vault: {}", r.display());
    }

    // Terminal setup — panic-safe restore via a guard.
    terminal::enable_raw_mode()?;
    let mut stdout = io::stdout();
    execute!(stdout, EnterAlternateScreen)?;
    let mut term = Terminal::new(CrosstermBackend::new(stdout))?;
    let _guard = TerminalGuard;

    while !app.should_quit {
        term.draw(|f| ui::draw(f, &mut app))?;
        if let Event::Key(key) = event::read()? {
            if key.kind != KeyEventKind::Press {
                continue;
            }
            handle_key(&mut app, key);
        }
    }

    // Persist state on clean exit (best-effort).
    let out = TuiState {
        last_folder: root.map(|r| r.to_string_lossy().into_owned()),
        tree_visible: app.tree_visible,
        preview_visible: app.preview_visible,
    };
    let _ = config::save(&out);
    Ok(())
}

fn handle_key(app: &mut App, key: ratatui::crossterm::event::KeyEvent) {
    use app::{Focus, Mode};
    if app.mode == Mode::ConfirmQuit {
        match key.code {
            KeyCode::Char('y') => app.confirm_quit(true),
            KeyCode::Char('n') | KeyCode::Esc => app.confirm_quit(false),
            _ => {}
        }
        return;
    }
    let focus_tree = app.focus == Focus::Tree;
    match resolve(key, focus_tree) {
        Some(action) => app.apply(action),
        None => {
            // Fall through to the modeless editor when it's focused (text editing).
            if app.focus == Focus::Editor {
                app.buffer.input(key);
            }
        }
    }
}

/// Restores the terminal on drop — even on panic — so a crash never leaves the
/// user's shell in raw mode / the alternate screen.
struct TerminalGuard;
impl Drop for TerminalGuard {
    fn drop(&mut self) {
        let _ = terminal::disable_raw_mode();
        let _ = execute!(io::stdout(), LeaveAlternateScreen);
    }
}
```

- [ ] **Step 4: Build and verify the whole crate compiles + tests pass**

Run: `cargo test -p toril-tui`
Expected: all tests across modules pass.
Run: `cargo build -p toril-tui`
Expected: clean build. Fix any ratatui/edtui/crossterm signature mismatches against the installed versions (common ones: `Terminal::new`, `CrosstermBackend`, `event::read`, `EditorEventHandler::on_key_event`).

- [ ] **Step 5: Manual on-device smoke test**

Run: `cargo run -p toril-tui -- <path-to-a-folder-with-md-files>`
Verify by hand:
- Tree lists the `.md` files; ↑/↓ move the selection; Enter opens a file into the editor.
- Type to edit; the title shows ` *`; `Ctrl-S` saves and the `*` clears.
- Reopen the file in a normal editor (or `cat`) — bytes match what you typed, trailing newline preserved.
- `Ctrl-\` toggles the tree; `Ctrl-Shift-\` toggles the preview; the preview reflects edits.
- `Ctrl-Q` on a dirty buffer prompts; `n` cancels, `y` quits. On a clean buffer it quits immediately.
- After a clean quit, relaunching with no argument reopens the same vault (last folder persisted).

- [ ] **Step 6: Lint + commit**

```bash
cargo fmt --all && cargo clippy -p toril-tui
git add src-tauri/tui/src/main.rs src-tauri/Cargo.lock
git commit -m "feat(tui): terminal lifecycle + event loop + launch-path parsing"
```

---

## MVP acceptance verification (do last)

Run the full suite and confirm the spec's acceptance criteria (§9):

- [ ] `cargo test -p toril-tui` — all green.
- [ ] `cargo fmt --all --check` — clean.
- [ ] `cargo clippy -p toril-tui` — no warnings.
- [ ] Manual: launch with a folder arg → browse → open → edit → `Ctrl-S` → bytes match (byte-exact incl. trailing newline).
- [ ] Manual: preview toggles and reflects edits; tree toggles.
- [ ] Manual: dirty-quit prompts; clean-quit exits immediately.
- [ ] Manual: runs on this (webview-free) box — proving the fallback.
- [ ] Update `CHANGELOG.md` with a Toril-TUI MVP entry (do not tag a release yet).

---

## Self-review notes (coverage against the spec)

- Spec §3.1 crate location → Task 1. §3.2 reuse map (`fsatomic`/`vaultscan`) → Tasks 2, 6, 8. §3.3 deps → Task 1. **Editor widget resolved to `edtui` (emacs/modeless mode) instead of `tui-textarea`** — a §2 health decision (tui-textarea pins ratatui 0.29 and is stale; edtui targets the ratatui 0.30 ecosystem and offers modeless editing). `termimad` preview deviation and `ammonia`/RTF export remain Phase-2/3, not here.
- §4 modules → one task each (`vault` T2, `config` T3, `keymap` T4, `tree` T5, `editor` T6, `preview` T7, `app` T8, `ui` T9, `main` T10). `search.rs`/`theme.rs` are Phase-2+ and intentionally omitted from the MVP; `theme` is folded as `focus_style` in `ui.rs`.
- §5 keybindings → Task 4 + Task 10 (`handle_key`). MVP subset only (Save, toggles, focus, tree nav, quit); Open/Save-As/Export prompts are Phase 2.
- §6 data flow (open/edit/save/preview) → Tasks 8 + 10. §7 data safety: atomic + byte-exact asserted in Tasks 2, 6, 8; dirty-quit guard in Task 8/10.
- §8 testing: pure units (T2–T8), TestBackend snapshot (T9), manual run (T10). §9 MVP acceptance → final checklist.
