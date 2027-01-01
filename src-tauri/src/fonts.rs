//! The installed font families, for the settings' font menus (GPUI listed
//! them with `all_font_names`). Read once: scanning the system's fonts takes
//! a moment, and the list doesn't change while the app runs often enough to matter.
use std::{collections::BTreeMap, sync::OnceLock};

static FAMILIES: OnceLock<Vec<String>> = OnceLock::new();

/// Installed families by name, case-insensitively sorted.
#[tauri::command(async)]
pub fn list_fonts() -> Vec<String> {
    FAMILIES
        .get_or_init(|| {
            let mut db = fontdb::Database::new();
            db.load_system_fonts();
            // The first name is the English one, if there is one.
            families(db.faces().filter_map(|face| face.families.first().map(|(name, _)| name.clone())))
        })
        .clone()
}

/// Faces grouped into families; the system's private ones (a leading dot on macOS) left out.
fn families(names: impl Iterator<Item = String>) -> Vec<String> {
    let mut by_key = BTreeMap::new();
    for name in names {
        if name.is_empty() || name.starts_with('.') {
            continue;
        }
        by_key.entry(name.to_lowercase()).or_insert(name);
    }
    by_key.into_values().collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn groups_faces_and_hides_private_fonts() {
        let names = ["Menlo", "arial", ".SF NS", "Menlo", ""].map(String::from);
        assert_eq!(families(names.into_iter()), ["arial", "Menlo"]);
    }
}
