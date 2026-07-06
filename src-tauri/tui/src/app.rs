//! The App state machine: it owns the tree, the open buffer, focus, and pane
//! visibility, and turns `Action`s into state changes. Rendering (ui.rs) and the
//! event loop (main.rs) are separate; this layer is pure enough to unit-test.

use crate::editor::Buffer;
use crate::keymap::Action;
use crate::tree::FileTree;
use crate::{config::TuiState, vault};
use std::path::PathBuf;

#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum Focus {
    Tree,
    Editor,
}

#[derive(Debug, PartialEq, Eq, Clone, Copy)]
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
        if self.buffer.is_dirty() {
            self.status = "Unsaved changes — save (Ctrl-S) before opening another file".into();
            return;
        }
        let Some(row) = self.tree.selected() else {
            return;
        };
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
    use std::path::Path;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn state() -> TuiState {
        TuiState::default()
    }

    fn typ(app: &mut App, c: char) {
        app.buffer
            .input(KeyEvent::new(KeyCode::Char(c), KeyModifiers::NONE));
    }

    fn temp_file(tag: &str, content: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("toril-tui-app-{tag}-{nanos}"));
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("note.md");
        fsatomic::atomic_write(&f, content.as_bytes()).unwrap();
        f
    }

    fn node_for(path: &Path) -> vaultscan::FileNode {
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

    #[test]
    fn opening_another_file_with_dirty_buffer_is_refused() {
        let f1 = temp_file("switch-a", "first file\n");
        let f2 = temp_file("switch-b", "second file\n");
        let mut app = App::new(vec![node_for(&f1), node_for(&f2)], &state());

        // Open the first file, then dirty it.
        app.apply(Action::OpenSelected);
        assert_eq!(app.buffer.path.as_deref(), Some(f1.as_path()));
        typ(&mut app, 'z');
        assert!(app.buffer.is_dirty());

        // Move selection to the second file and try to open it.
        app.tree.move_down();
        app.apply(Action::OpenSelected);

        // The switch must be refused: buffer is still the (still-dirty) first file.
        assert_eq!(app.buffer.path.as_deref(), Some(f1.as_path()));
        assert!(app.buffer.text().contains("first file"));
        assert!(app.buffer.is_dirty());
        assert!(app.status.contains("Unsaved changes"));
    }

    #[test]
    fn opening_a_file_into_a_clean_buffer_still_works() {
        let f1 = temp_file("clean-a", "first file\n");
        let f2 = temp_file("clean-b", "second file\n");
        let mut app = App::new(vec![node_for(&f1), node_for(&f2)], &state());

        // First open succeeds against the initial clean (untitled) buffer.
        app.apply(Action::OpenSelected);
        assert_eq!(app.buffer.path.as_deref(), Some(f1.as_path()));
        assert!(app.buffer.text().contains("first file"));
        assert!(!app.buffer.is_dirty());

        // Buffer is clean, so switching to the second file is allowed.
        app.tree.move_down();
        app.apply(Action::OpenSelected);
        assert_eq!(app.buffer.path.as_deref(), Some(f2.as_path()));
        assert!(app.buffer.text().contains("second file"));
    }
}
