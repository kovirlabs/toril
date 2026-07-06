//! The editing surface: a thin wrapper over `edtui` in MODELESS (emacs) mode. The
//! buffer holds the markdown source *directly*, so `text()` round-trips byte-for-
//! byte for LF content (§3.2). Dirty state is a comparison against the last-saved
//! snapshot. Doc stats port the desktop status bar's pure counters (statusbar.ts).
//!
//! Not yet wired into `main` — a later task (app.rs) constructs and drives a
//! `Buffer`. Silence `dead_code` until then rather than leave `cargo clippy`
//! dirty. Remove this allow once wired.
#![allow(dead_code)]

use edtui::{EditorEventHandler, EditorMode, EditorState, Lines};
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
    ///
    /// edtui's `EditorState` still carries an internal `EditorMode` (a legacy of
    /// its vim-mode roots) that defaults to `Normal`, in which typed characters
    /// are interpreted as commands rather than inserted. Emacs mode's
    /// keybindings only ever act in `Insert`/`Search` mode (there are no
    /// `Normal`-mode bindings at all), so a truly *modeless* buffer must start
    /// — and stay — in `Insert` mode; nothing in the emacs keymap ever switches
    /// away from it.
    pub fn new() -> Self {
        let mut state = EditorState::new(Lines::default());
        state.mode = EditorMode::Insert;
        Buffer {
            state,
            events: EditorEventHandler::emacs_mode(),
            path: None,
            saved: String::new(),
        }
    }

    /// A buffer loaded from a file's content. edtui's `Lines::from` re-appends an
    /// empty row on a trailing '\n', so `text()` reproduces the exact LF bytes.
    pub fn from_file(path: PathBuf, content: &str) -> Self {
        let mut state = EditorState::new(Lines::from(content));
        state.mode = EditorMode::Insert;
        Buffer {
            state,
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

impl Default for Buffer {
    fn default() -> Self {
        Self::new()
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
    let reading_min = if words == 0 {
        0
    } else {
        words.div_ceil(200).max(1)
    };
    DocStats {
        words,
        chars,
        reading_min,
    }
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
