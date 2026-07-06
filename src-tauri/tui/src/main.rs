mod app;
mod config;
mod editor;
mod keymap;
mod preview;
mod tree;
mod ui;
mod vault;

use app::App;
use config::TuiState;
use keymap::resolve;
use ratatui::crossterm::event::{self, Event, KeyCode, KeyEventKind};
use ratatui::crossterm::terminal::{EnterAlternateScreen, LeaveAlternateScreen};
use ratatui::crossterm::{execute, terminal};
use ratatui::{Terminal, backend::CrosstermBackend};
use std::io;
use std::path::PathBuf;

/// The path Toril-TUI was launched with: the first non-flag argument after the
/// executable. Pure, so the rule is testable (mirrors the desktop `launch_path_from_args`).
fn launch_target<I: IntoIterator<Item = String>>(args: I) -> Option<PathBuf> {
    args.into_iter()
        .skip(1)
        .find(|a| !a.is_empty() && !a.starts_with('-'))
        .map(PathBuf::from)
}

fn main() {
    if let Err(e) = run() {
        eprintln!("toril-tui: {e}");
        std::process::exit(1);
    }
}

fn run() -> io::Result<()> {
    let state = config::load();

    // Resolve the vault root: launch arg wins, else the last folder.
    let root: Option<PathBuf> =
        launch_target(std::env::args()).or_else(|| state.last_folder.as_ref().map(PathBuf::from));

    let nodes = match &root {
        Some(r) => vault::scan_tree(r).unwrap_or_default(),
        None => Vec::new(),
    };
    let mut app = App::new(nodes, &state);
    if let Some(r) = &root {
        app.status = format!("Vault: {}", r.display());
    }

    // Terminal setup — panic-safe restore via a guard, constructed before any
    // terminal mutation so a failure partway through setup still restores the
    // shell (LeaveAlternateScreen is harmless if the alt screen was never entered).
    terminal::enable_raw_mode()?;
    let _guard = TerminalGuard;
    let mut stdout = io::stdout();
    execute!(stdout, EnterAlternateScreen)?;
    let mut term = Terminal::new(CrosstermBackend::new(stdout))?;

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

#[cfg(test)]
mod tests {
    use super::launch_target;
    use std::path::PathBuf;

    fn v(parts: &[&str]) -> Vec<String> {
        parts.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn takes_first_non_flag_arg() {
        assert_eq!(
            launch_target(v(&["toril-tui", "/notes"])),
            Some(PathBuf::from("/notes"))
        );
        assert_eq!(
            launch_target(v(&["toril-tui", "--x", "note.md"])),
            Some(PathBuf::from("note.md"))
        );
        assert_eq!(launch_target(v(&["toril-tui"])), None);
    }
}
