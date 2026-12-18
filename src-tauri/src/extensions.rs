use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

const MAX_EXTENSIONS: usize = 16;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocalExtensionItem {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub subtitle: String,
    #[serde(default)]
    pub value: String,
    #[serde(default)]
    pub badge: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionsSnapshot {
    pub path: String,
    pub available: bool,
    pub items: Vec<LocalExtensionItem>,
    pub error: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ManifestFile {
    #[serde(default)]
    items: Vec<LocalExtensionItem>,
}

fn default_manifest_path() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(|home| PathBuf::from(home).join(".omni-island").join("extensions.json"))
}

pub fn load_extensions_from_path(path: &Path) -> ExtensionsSnapshot {
    let display_path = path.to_string_lossy().to_string();
    if !path.exists() {
        return ExtensionsSnapshot {
            path: display_path,
            available: false,
            items: Vec::new(),
            error: None,
        };
    }
    let raw = match fs::read_to_string(path) {
        Ok(text) => text,
        Err(err) => {
            return ExtensionsSnapshot {
                path: display_path,
                available: false,
                items: Vec::new(),
                error: Some(err.to_string()),
            }
        }
    };
    let parsed: ManifestFile = match serde_json::from_str(&raw) {
        Ok(manifest) => manifest,
        Err(err) => {
            return ExtensionsSnapshot {
                path: display_path,
                available: false,
                items: Vec::new(),
                error: Some(err.to_string()),
            }
        }
    };
    let mut seen = std::collections::HashSet::new();
    let items = parsed
        .items
        .into_iter()
        .filter(|item| !item.id.trim().is_empty() && !item.title.trim().is_empty())
        .filter(|item| seen.insert(item.id.clone()))
        .take(MAX_EXTENSIONS)
        .collect();
    ExtensionsSnapshot {
        path: display_path,
        available: true,
        items,
        error: None,
    }
}

#[tauri::command]
pub fn extensions_list() -> ExtensionsSnapshot {
    match default_manifest_path() {
        Some(path) => load_extensions_from_path(&path),
        None => ExtensionsSnapshot {
            path: String::new(),
            available: false,
            items: Vec::new(),
            error: None,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_manifest_returns_empty_without_error() {
        let missing = std::env::temp_dir().join("omni-island-missing-ext-manifest.json");
        let _ = fs::remove_file(&missing);
        let snap = load_extensions_from_path(&missing);
        assert!(!snap.available);
        assert!(snap.items.is_empty());
        assert!(snap.error.is_none());
    }

    #[test]
    fn manifest_deduplicates_and_caps_items() {
        let file = std::env::temp_dir().join("omni-island-test-ext-manifest.json");
        let payload = r#"{
            "items": [
                {"id": "a", "title": "Build", "value": "OK"},
                {"id": "a", "title": "Duplicate", "value": "NO"},
                {"id": "", "title": "Invalid", "value": "NO"},
                {"id": "b", "title": "Deploy", "badge": "v0.7"}
            ]
        }"#;
        fs::write(&file, payload).unwrap();
        let snap = load_extensions_from_path(&file);
        let _ = fs::remove_file(&file);
        assert!(snap.available);
        assert!(snap.error.is_none());
        assert_eq!(snap.items.len(), 2);
        assert_eq!(snap.items[0].id, "a");
        assert_eq!(snap.items[1].id, "b");
    }
}
