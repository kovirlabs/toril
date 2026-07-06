//! The workspace file tree, flattened into display rows with a moving selection.
//! Directories are always expanded in the MVP (matches the desktop sidebar's
//! default). Pure — no ratatui — so navigation is unit-testable.
//!
//! Not yet wired into `main` — a later task adds the TUI view/app layer that
//! calls these. Silence `dead_code` until then rather than leave `cargo
//! clippy` dirty. Remove this allow once wired.
#![allow(dead_code)]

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
        FileNode {
            name: name.into(),
            path: format!("/{name}"),
            is_dir: false,
            children: vec![],
        }
    }
    fn dir(name: &str, children: Vec<FileNode>) -> FileNode {
        FileNode {
            name: name.into(),
            path: format!("/{name}"),
            is_dir: true,
            children,
        }
    }

    #[test]
    fn flattens_depth_first_with_depth() {
        let nodes = vec![dir("sub", vec![file("inner.md")]), file("top.md")];
        let t = FileTree::from_nodes(&nodes);
        let shape: Vec<(usize, &str)> = t
            .rows()
            .iter()
            .map(|r| (r.depth, r.name.as_str()))
            .collect();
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
