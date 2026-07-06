//! Persisted TUI state (last folder + pane visibility), stored as JSON in the
//! per-user config dir — never in the vault (§1). Best-effort: a missing/corrupt
//! file loads as defaults so it can never block startup (mirrors settings.rs).
//!
//! Not yet wired into `main` — a later task adds the TUI event loop that calls
//! these. Silence `dead_code` until then rather than leave `cargo clippy` dirty.
#![allow(dead_code)]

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
        Self {
            last_folder: None,
            tree_visible: true,
            preview_visible: true,
        }
    }
}

fn state_path() -> Option<PathBuf> {
    dirs::config_dir().map(|d| d.join("toril").join(STATE_FILE))
}

/// Load state; defaults on missing/corrupt file.
pub fn load() -> TuiState {
    let Some(path) = state_path() else {
        return TuiState::default();
    };
    match fsatomic::read_to_string(&path) {
        Ok(text) => serde_json::from_str(&text).unwrap_or_default(),
        Err(_) => TuiState::default(),
    }
}

/// Persist state atomically, creating the config dir if needed. Best-effort.
pub fn save(state: &TuiState) -> Result<(), String> {
    let Some(path) = state_path() else {
        return Err("no config dir".into());
    };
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
