//! Workspace commands (CLAUDE.md §5): list a folder's markdown tree and watch
//! it for external changes (the folder may be a live Obsidian vault, §11).

use std::path::Path;
use std::sync::Mutex;

use notify::event::{AccessKind, AccessMode};
use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use tauri::{AppHandle, Emitter, State};
use vaultscan::FileNode;

/// Holds the active recursive watcher so it stays alive for the session.
/// Replacing it (a new `watch_folder` call) drops the previous one.
#[derive(Default)]
pub struct WatcherState(Mutex<Option<RecommendedWatcher>>);

/// Emitted to the frontend on `workspace:change` when the watcher fires.
#[derive(Clone, Serialize)]
struct ChangeEvent {
    kind: &'static str,
    paths: Vec<String>,
}

/// Recursively list the markdown tree under `path`.
#[tauri::command]
pub fn open_folder(path: String) -> Result<Vec<FileNode>, String> {
    vaultscan::scan(&path).map_err(|e| e.to_string())
}

/// Start watching `path` recursively, emitting `workspace:change` events.
/// A second call replaces the previous watcher.
#[tauri::command]
pub fn watch_folder(
    path: String,
    app: AppHandle,
    state: State<'_, WatcherState>,
) -> Result<(), String> {
    let emitter = app.clone();
    let mut watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
        let Ok(event) = res else { return };
        if let Some(change) = change_event(&event) {
            let _ = emitter.emit("workspace:change", change);
        }
    })
    .map_err(|e| e.to_string())?;

    watcher
        .watch(Path::new(&path), RecursiveMode::Recursive)
        .map_err(|e| e.to_string())?;

    // Keep the watcher alive; dropping the previous one stops the old watch.
    *state.0.lock().map_err(|e| e.to_string())? = Some(watcher);
    Ok(())
}

/// The event to send on for `event`, or `None` if nothing changed.
///
/// Linux reports every *open* of a file or folder. Toril answers a change by
/// listing the folder and re-reading notes, so passing those on would make each
/// answer trigger the next one, forever. The end of a write is also an access
/// event, and the only one a memory-mapped write produces, so that one counts.
fn change_event(event: &notify::Event) -> Option<ChangeEvent> {
    let written = EventKind::Access(AccessKind::Close(AccessMode::Write));
    if matches!(event.kind, EventKind::Access(_)) && event.kind != written {
        return None;
    }
    Some(ChangeEvent {
        kind: classify(&event.kind),
        paths: event
            .paths
            .iter()
            .map(|p| p.to_string_lossy().into_owned())
            .collect(),
    })
}

fn classify(kind: &EventKind) -> &'static str {
    match kind {
        EventKind::Create(_) => "create",
        EventKind::Modify(_) | EventKind::Access(_) => "modify",
        EventKind::Remove(_) => "remove",
        _ => "other",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::sync::mpsc;
    use std::time::Duration;

    /// Every change a real watcher on `dir` forwards while `act` runs.
    fn changes_during(dir: &Path, act: impl FnOnce()) -> Vec<ChangeEvent> {
        let (tx, rx) = mpsc::channel();
        let mut watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
            if let Some(change) = res.ok().as_ref().and_then(change_event) {
                let _ = tx.send(change);
            }
        })
        .unwrap();
        watcher.watch(dir, RecursiveMode::Recursive).unwrap();
        act();
        let mut seen = Vec::new();
        while let Ok(change) = rx.recv_timeout(Duration::from_millis(400)) {
            seen.push(change);
        }
        seen
    }

    #[test]
    fn reading_the_vault_is_not_a_change_but_writing_is() {
        let dir = std::env::temp_dir().join(format!("toril-watch-{}", std::process::id()));
        fs::create_dir_all(dir.join("sub")).unwrap();
        let note = dir.join("sub/note.md");
        fs::write(&note, "one").unwrap();

        let reads = changes_during(&dir, || {
            vaultscan::scan(&dir).unwrap();
            fs::read(&note).unwrap();
        });
        let writes = changes_during(&dir, || fs::write(&note, "two").unwrap());
        let _ = fs::remove_dir_all(&dir);

        let reads: Vec<_> = reads.iter().map(|c| (c.kind, &c.paths)).collect();
        assert!(
            reads.is_empty(),
            "reads were reported as changes: {reads:?}"
        );
        assert!(writes.iter().any(|c| c.kind == "modify"));
    }
}
