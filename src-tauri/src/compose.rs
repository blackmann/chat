//! What the composer sends: its text, with each mention chip standing at an
//! object character (U+FFFC), written out three ways (ported from the GPUI
//! composer): by name for a thread's title, by path for the agent, and as a
//! chip link the transcript draws as it looked in the composer.
use serde::Deserialize;
use std::path::PathBuf;

/// Where a chip sits in the composer's text.
pub const OBJ: char = '\u{FFFC}';

#[derive(Clone, Debug, Default, Deserialize)]
pub struct Draft {
    pub text: String,
    /// One per object character in `text`, in order.
    #[serde(default)]
    pub chips: Vec<Chip>,
}

/// A chip: a file, folder, symbol or snippet.
#[derive(Clone, Debug, Default, Deserialize)]
pub struct Chip {
    pub label: String,
    /// What the agent receives in the chip's place: a path, or a snippet.
    pub sent: String,
    /// A one-line reference kept in the transcript's chip.
    #[serde(default)]
    pub reference: String,
    /// The icon drawn in the chip, by kind of file.
    #[serde(default)]
    pub icon: String,
    /// A picture to show while the chip is hovered.
    #[serde(default)]
    pub image: Option<PathBuf>,
}

/// What a chip becomes when the composer's text leaves it.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Mentions {
    /// Its name, as in a thread's title.
    Names,
    /// Its path, so the agent knows where the file is.
    Paths,
    /// A chip link the transcript draws as it looked in the composer.
    Chips,
}

impl Draft {
    pub fn plain(text: impl Into<String>) -> Self {
        Self { text: text.into(), chips: Vec::new() }
    }

    /// The text with each chip written out by `f`.
    pub fn render_with(&self, mut f: impl FnMut(&Chip) -> String) -> String {
        let mut out = String::with_capacity(self.text.len());
        let mut chips = self.chips.iter();
        for piece in self.text.split_inclusive(OBJ) {
            match piece.strip_suffix(OBJ) {
                Some(before) => {
                    out.push_str(before);
                    if let Some(chip) = chips.next() {
                        out.push_str(&f(chip));
                    }
                }
                None => out.push_str(piece),
            }
        }
        out
    }

    pub fn render(&self, mode: Mentions) -> String {
        self.render_with(|chip| match mode {
            Mentions::Names => chip.label.clone(),
            Mentions::Paths => chip.sent.clone(),
            Mentions::Chips => format!("[{}](<chip:{}|{}>)", escape_markdown(&chip.label), chip_icon(&chip.icon, chip.image.as_deref()), chip.reference.replace(['<', '>', '\n'], "")),
        })
    }

    /// Leading and trailing whitespace off; chips are never whitespace.
    pub fn trimmed(&self) -> Self {
        let start = self.text.len() - self.text.trim_start().len();
        let end = self.text.trim_end().len().max(start);
        let first = self.text[..start].matches(OBJ).count();
        let count = self.text[start..end].matches(OBJ).count();
        Self { text: self.text[start..end].to_string(), chips: self.chips.iter().skip(first).take(count).cloned().collect() }
    }
}

/// Backslash-escape what Markdown would otherwise read as syntax.
fn escape_markdown(text: &str) -> String {
    text.chars().fold(String::new(), |mut out, c| {
        if matches!(c, '\\' | '`' | '*' | '_' | '[' | ']' | '<' | '>') {
            out.push('\\');
        }
        out.push(c);
        out
    })
}

/// A chip's icon as its transcript link carries it, with the picture's path
/// after a `#`, escaped so it survives the link.
pub fn chip_icon(icon: &str, image: Option<&std::path::Path>) -> String {
    let Some(image) = image else { return icon.to_string() };
    let mut out = format!("{icon}#");
    for c in image.to_string_lossy().chars() {
        match c {
            '%' | '|' | '#' | '<' | '>' | '\\' | '&' | '\n' => out.push_str(&format!("%{:02X}", c as u32)),
            c => out.push(c),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn chip(label: &str, sent: &str) -> Chip {
        Chip { label: label.into(), sent: sent.into(), reference: sent.into(), icon: "icons/file.svg".into(), image: None }
    }

    #[test]
    fn writes_chips_out_three_ways() {
        let draft = Draft { text: format!("  fix {OBJ} and {OBJ} \n"), chips: vec![chip("main.rs", "@src/main.rs"), chip("a_b.rs", "@a_b.rs")] }.trimmed();
        assert_eq!(draft.render(Mentions::Names), "fix main.rs and a_b.rs");
        assert_eq!(draft.render(Mentions::Paths), "fix @src/main.rs and @a_b.rs");
        assert_eq!(draft.render(Mentions::Chips), "fix [main.rs](<chip:icons/file.svg|@src/main.rs>) and [a\\_b.rs](<chip:icons/file.svg|@a_b.rs>)");
    }

    #[test]
    fn a_chips_picture_rides_in_its_icon() {
        assert_eq!(chip_icon("i.svg", Some(std::path::Path::new("/tmp/a#b.png"))), "i.svg#/tmp/a%23b.png");
    }
}
