//! Repairing notes that Toril before v1.1.2 damaged (CLAUDE.md §5, ROADMAP H1).
//!
//! Rust finds the files that might be affected and writes them. What to change is
//! decided in the frontend (`src/editor/repair.ts`), because only the editor's
//! own parser can prove that a change is safe.
//!
//! This writes to many notes at once, so it is stricter than an ordinary save:
//! only notes in the open folder, only over the exact text that was previewed,
//! and only once that text is in version history.

use std::path::Path;

use serde::Serialize;
use tauri::{AppHandle, State};
use vaultsearch::{Index, SkippedFile};

use super::search::SearchState;
use super::snapshots::{history_root, now_ms, snapshot_on_save};

/// Every damaged note holds at least one of these. Most notes that do are fine.
const NEEDLES: [&str; 8] = [r"\[", r"\_", r"\#", r"\=", r"\~", r"\*", r"\@", r"\`"];

#[derive(Serialize)]
pub struct RepairCandidates {
    /// Notes worth checking, in path order.
    paths: Vec<String>,
    /// Notes that could not be read, and so were not checked.
    skipped: Vec<SkippedFile>,
}

/// The notes in the open folder that might be damaged, read from disk now.
///
/// Off the main thread, because it reads the whole folder.
#[tauri::command(async)]
pub fn find_repair_candidates(
    folder: String,
    state: State<'_, SearchState>,
) -> Result<RepairCandidates, String> {
    let root = {
        let index = state.0.lock().map_err(|e| e.to_string())?;
        // The index follows a moment after the folder is opened.
        match index.root() {
            Some(root) if root == Path::new(&folder) => root.to_path_buf(),
            _ => return Err("The folder is still loading. Try again in a moment.".into()),
        }
    };
    let fresh = Index::load(&root).map_err(|e| e.to_string())?;
    let found = RepairCandidates {
        paths: fresh
            .paths_containing_any(&NEEDLES)
            .iter()
            .map(|p| p.to_string_lossy().into_owned())
            .collect(),
        skipped: fresh.skipped().to_vec(),
    };
    let mut index = state.0.lock().map_err(|e| e.to_string())?;
    // Another folder may have been opened meanwhile.
    if index.root() != Some(root.as_path()) {
        return Err("The folder changed during the search.".into());
    }
    *index = fresh;
    Ok(found)
}

/// Replace `expected` with `content` in one note. `false` means the note no
/// longer holds `expected`, and nothing was written.
#[tauri::command(async)]
pub fn repair_note(
    app: AppHandle,
    state: State<'_, SearchState>,
    path: String,
    expected: String,
    content: String,
) -> Result<bool, String> {
    let history = history_root(&app)?;
    let written = {
        let index = state.0.lock().map_err(|e| e.to_string())?;
        write(&index, &history, &path, &expected, &content)?
    };
    if written {
        snapshot_on_save(&app, &path, content.as_bytes());
    }
    Ok(written)
}

fn write(
    index: &Index,
    history: &Path,
    path: &str,
    expected: &str,
    content: &str,
) -> Result<bool, String> {
    if !index.allows_write(Path::new(path)) {
        return Err("This note is not in the open folder.".into());
    }
    // Unlike a save, no history means no write.
    snapshots::snapshot_existing(history, path, now_ms())
        .map_err(|e| format!("Its current text could not be kept in version history: {e}"))?;
    fsatomic::write_if_unchanged(path, expected.as_bytes(), content.as_bytes())
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;

    fn vault(tag: &str) -> (PathBuf, PathBuf, Index) {
        let base = std::env::temp_dir().join(format!("toril-repair-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(base.join("vault")).unwrap();
        let note = base.join("vault/n.md");
        fs::write(&note, r"\[\[x]]").unwrap();
        let index = Index::load(base.join("vault")).unwrap();
        (base, note, index)
    }

    #[test]
    fn keeps_the_old_text_in_history_then_writes() {
        let (base, note, index) = vault("ok");
        let (history, path) = (base.join("history"), note.to_string_lossy());
        assert_eq!(
            write(&index, &history, &path, r"\[\[x]]", "[[x]]"),
            Ok(true)
        );
        assert_eq!(fs::read_to_string(&note).unwrap(), "[[x]]");
        let versions = snapshots::list(&history, &path);
        assert_eq!(
            snapshots::read(&history, &path, &versions[0].hash).unwrap(),
            r"\[\[x]]"
        );
        let _ = fs::remove_dir_all(base);
    }

    #[test]
    fn writes_nothing_when_history_fails_or_the_note_changed() {
        let (base, note, index) = vault("no");
        let path = note.to_string_lossy();
        // A file where the history folder should go.
        fs::write(base.join("blocked"), "").unwrap();
        assert!(write(&index, &base.join("blocked"), &path, r"\[\[x]]", "[[x]]").is_err());
        assert_eq!(
            write(&index, &base.join("history"), &path, "other", "[[x]]"),
            Ok(false)
        );
        assert!(
            write(
                &Index::new(),
                &base.join("history"),
                &path,
                r"\[\[x]]",
                "[[x]]"
            )
            .is_err()
        );
        assert_eq!(fs::read_to_string(&note).unwrap(), r"\[\[x]]");
        let _ = fs::remove_dir_all(base);
    }
}
