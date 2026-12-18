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
    items: Vec<serde_json::Value>,
}

fn default_manifest_path() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(|home| {
            PathBuf::from(home)
                .join(".omni-island")
                .join("extensions.json")
        })
}

pub fn load_extensions_from_path(path: &Path) -> ExtensionsSnapshot {
    let display_path = path.to_string_lossy().to_string();
    if matches!(path.try_exists(), Ok(false)) {
        return ExtensionsSnapshot {
            path: display_path,
            available: false,
            items: Vec::new(),
            error: None,
        };
    }
    use std::io::Read;
    const LIMIT: u64 = 256 * 1024;
    let read = || -> std::io::Result<String> {
        if !fs::symlink_metadata(path)?.is_file() {
            return Err(std::io::Error::other("Expected a regular manifest"));
        }
        let mut raw = String::new();
        fs::File::open(path)?
            .take(LIMIT + 1)
            .read_to_string(&mut raw)?;
        if raw.len() as u64 > LIMIT {
            return Err(std::io::Error::other("Manifest too large"));
        }
        Ok(raw)
    };
    let raw = match read() {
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
        .filter_map(|value| serde_json::from_value::<LocalExtensionItem>(value).ok())
        .map(|mut item| {
            item.id = item.id.trim().into();
            item
        })
        .filter(|item| {
            item.id.len() <= 128 && !item.id.trim().is_empty() && !item.title.trim().is_empty()
        })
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
    fn invalid_or_oversized_manifest_reports_error() {
        let path = std::env::temp_dir().join(format!("ext-invalid-{}", std::process::id()));
        for bytes in [b"{".to_vec(), vec![b' '; 262145]] {
            fs::write(&path, bytes).unwrap();
            let result = load_extensions_from_path(&path);
            assert!(!result.available && result.error.is_some() && result.items.is_empty());
        }
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn manifest_deduplicates_and_caps_items() {
        let file = std::env::temp_dir().join("omni-island-test-ext-manifest.json");
        let payload = r#"{
            "items": [
                {"id": "a", "title": "Build", "value": "OK"},
                null, {"id": 1}, {"id": " a ", "title": "Duplicate", "value": "NO"},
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
