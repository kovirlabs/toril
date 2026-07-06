//! The single keybinding → action registry. Every input surface resolves through
//! `resolve`, so adding an action is a one-entry change (CLAUDE.md §14 / R4).
//! Bindings mirror the desktop app's §8 shortcuts where they apply.
//!
//! Not yet wired into `main` — a later task (`app.rs`) adds the event loop that
//! calls `resolve`. Silence `dead_code` until then rather than leave `cargo
//! clippy` dirty.
#![allow(dead_code)]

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
                key(
                    KeyCode::Char('\\'),
                    KeyModifiers::CONTROL | KeyModifiers::SHIFT
                ),
                false
            ),
            Some(Action::TogglePreview)
        );
    }

    #[test]
    fn plain_char_falls_through_to_editor() {
        assert_eq!(
            resolve(key(KeyCode::Char('a'), KeyModifiers::NONE), false),
            None
        );
    }

    #[test]
    fn arrows_navigate_only_when_tree_focused() {
        assert_eq!(
            resolve(key(KeyCode::Up, KeyModifiers::NONE), true),
            Some(Action::TreeUp)
        );
        assert_eq!(resolve(key(KeyCode::Up, KeyModifiers::NONE), false), None);
    }
}
