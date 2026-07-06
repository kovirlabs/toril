//! The single bridge from the TUI to Toril's shared logic crates. Every disk
//! access goes through here so it stays in one audited place (mirrors the app's
//! `commands/` layer). Saves are atomic and byte-exact (§3.1/§3.2).
//!
//! Not yet wired into `main` — a later task adds the TUI event loop that calls
//! these. Silence `dead_code` until then rather than leave `cargo clippy` dirty.
#![allow(dead_code)]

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
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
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
