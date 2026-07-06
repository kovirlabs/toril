//! A small, dependency-free markdown → ratatui `Text` renderer for the preview
//! pane. Deliberately minimal (headings, bullets, block quotes, fenced-code
//! dimming, everything else plain) — it is a *view*, never a save path, so it can
//! be lossy. Pure, so styling is unit-testable. (See the plan's §3.3 deviation
//! note: this replaces `termimad`, which doesn't compose with ratatui buffers.)
//!
//! `render` isn't wired into `main` yet (ui.rs uses it later) — remove this
//! allow once wired.
#![allow(dead_code)]

use ratatui::style::{Color, Modifier, Style};
use ratatui::text::{Line, Span, Text};

/// Render markdown source to styled terminal text (line-for-line with the source).
pub fn render(markdown: &str) -> Text<'static> {
    let mut lines: Vec<Line<'static>> = Vec::new();
    let mut in_code = false;
    for raw in markdown.split('\n') {
        let line = raw.to_owned();
        if line.trim_start().starts_with("```") {
            in_code = !in_code;
            lines.push(styled(line, Style::default().fg(Color::DarkGray)));
            continue;
        }
        if in_code {
            lines.push(styled(line, Style::default().fg(Color::Gray)));
            continue;
        }
        lines.push(render_line(line));
    }
    Text::from(lines)
}

fn render_line(line: String) -> Line<'static> {
    let trimmed = line.trim_start();
    if trimmed.starts_with('#') {
        return styled(
            line,
            Style::default()
                .fg(Color::Cyan)
                .add_modifier(Modifier::BOLD),
        );
    }
    if trimmed.starts_with("> ") {
        return styled(
            line,
            Style::default()
                .fg(Color::Green)
                .add_modifier(Modifier::ITALIC),
        );
    }
    if trimmed.starts_with("- ") || trimmed.starts_with("* ") {
        return styled(line, Style::default().fg(Color::Yellow));
    }
    styled(line, Style::default())
}

fn styled(content: String, style: Style) -> Line<'static> {
    Line::from(Span::styled(content, style))
}

#[cfg(test)]
mod tests {
    use super::*;
    use ratatui::style::Modifier;

    fn first_span_style(text: &Text<'static>, idx: usize) -> Style {
        text.lines[idx].spans[0].style
    }

    #[test]
    fn heading_is_bold() {
        let t = render("# Title");
        assert!(
            first_span_style(&t, 0)
                .add_modifier
                .contains(Modifier::BOLD)
        );
    }

    #[test]
    fn preserves_line_count() {
        let t = render("a\nb\nc");
        assert_eq!(t.lines.len(), 3);
    }

    #[test]
    fn code_fence_dims_body() {
        let t = render("```\ncode\n```");
        // The line inside the fence is styled gray, distinct from a plain line.
        assert_eq!(first_span_style(&t, 1).fg, Some(Color::Gray));
    }
}
