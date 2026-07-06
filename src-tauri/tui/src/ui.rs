//! ratatui rendering: tree │ editor │ preview, a status bar, and a key-hint line.
//! The editor pane is edtui's `EditorView`, which borrows the editor state
//! mutably — so `draw` takes `&mut App` and renders the editor LAST, after the
//! read-only panes. Panes toggle via `app.tree_visible`/`preview_visible`; a
//! `ConfirmQuit` overlay draws on top when quitting dirty.
//!
//! Not yet wired into `main` — Task 10 calls `draw` from the event loop. Silence
//! `dead_code` until then rather than leave `cargo clippy` dirty. Remove this
//! allow once wired.
#![allow(dead_code)]

use edtui::{EditorTheme, EditorView};
use ratatui::Frame;
use ratatui::layout::{Constraint, Direction, Layout, Rect};
use ratatui::style::{Modifier, Style};
use ratatui::text::{Line, Text};
use ratatui::widgets::{Block, Borders, Clear, List, ListItem, ListState, Paragraph, Wrap};

use crate::app::{App, Focus, Mode};
use crate::{editor, preview};

pub fn draw(f: &mut Frame, app: &mut App) {
    let vertical = Layout::default()
        .direction(Direction::Vertical)
        .constraints([
            Constraint::Min(1),
            Constraint::Length(1),
            Constraint::Length(1),
        ])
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
    let preview_area = if app.preview_visible {
        Some(cols[idx])
    } else {
        None
    };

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
    let block = Block::default()
        .borders(Borders::ALL)
        .title("Vault")
        .style(focus_style(app, Focus::Tree));
    let list = List::new(items)
        .block(block)
        .highlight_style(Style::default().add_modifier(Modifier::REVERSED));
    f.render_stateful_widget(list, area, &mut state);
}

fn draw_editor(f: &mut Frame, app: &mut App, area: Rect) {
    let title = match &app.buffer.path {
        Some(p) => p
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default(),
        None => "Untitled".into(),
    };
    let dirty = if app.buffer.is_dirty() { " *" } else { "" };
    let focused = app.focus == Focus::Editor;
    let mut block = Block::default()
        .borders(Borders::ALL)
        .title(format!("{title}{dirty}"));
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
    f.render_widget(
        Paragraph::new(text).block(block).wrap(Wrap { trim: false }),
        area,
    );
}

fn draw_status(f: &mut Frame, app: &App, area: Rect) {
    let s = editor::stats(&app.buffer.text());
    let read = if s.reading_min > 0 {
        format!(" · ~{} min", s.reading_min)
    } else {
        String::new()
    };
    let msg = if app.status.is_empty() {
        String::new()
    } else {
        format!(" — {}", app.status)
    };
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
    let block = Block::default()
        .borders(Borders::ALL)
        .title("Unsaved changes");
    f.render_widget(
        Paragraph::new("Discard changes and quit?  (y / n)").block(block),
        rect,
    );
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
    use ratatui::Terminal;
    use ratatui::backend::TestBackend;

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
