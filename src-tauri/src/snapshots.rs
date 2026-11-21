//! Snapshots: every read of a radio is kept on this computer, so changes can be
//! compared and undone. They hold channel keys, so files are private to the user.

use std::fs;
use std::path::{Path, PathBuf};

use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};

use crate::meshcore::McState;
use crate::meshtastic::RadioState;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Snapshot {
    pub label: String,
    pub state: RadioState,
}

#[derive(Debug, Clone, Serialize)]
pub struct Entry {
    pub file: String,
    pub node_id: String,
    pub label: String,
    pub read_at: String,
    pub name: String,
    /// "meshtastic" or "meshcore".
    pub system: String,
}

fn root(data: &Path) -> PathBuf {
    data.join("snapshots")
}

/// A MeshCore radio's snapshot. Kept in `mc-<node id>` folders.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct McSnapshot {
    pub label: String,
    pub meshcore: McState,
}

pub fn save(data: &Path, st: &RadioState, label: &str) -> Result<PathBuf> {
    let body = serde_json::to_vec_pretty(&Snapshot { label: label.into(), state: st.clone() })?;
    write_private(data, st.node_id.trim_start_matches('!'), &body)
}

pub fn save_mc(data: &Path, st: &McState, label: &str) -> Result<PathBuf> {
    let body = serde_json::to_vec_pretty(&McSnapshot { label: label.into(), meshcore: st.clone() })?;
    write_private(data, &format!("mc-{}", st.node_id), &body)
}

fn write_private(data: &Path, folder: &str, body: &[u8]) -> Result<PathBuf> {
    let dir = root(data).join(folder);
    fs::create_dir_all(&dir)?;
    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S%.3f");
    let p = dir.join(format!("{stamp}.json"));
    fs::write(&p, body)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&p, fs::Permissions::from_mode(0o600));
    }
    Ok(p)
}

pub fn list(data: &Path, node_id: Option<&str>) -> Result<Vec<Entry>> {
    let mut out = Vec::new();
    let r = root(data);
    let Ok(nodes) = fs::read_dir(&r) else { return Ok(out) };
    for n in nodes.flatten() {
        let nid = n.file_name().to_string_lossy().to_string();
        if node_id.is_some_and(|w| { let w = w.trim_start_matches('!'); w != nid && format!("mc-{w}") != nid }) {
            continue;
        }
        for f in fs::read_dir(n.path())?.flatten() {
            let Ok(text) = fs::read_to_string(f.path()) else { continue };
            let file = format!("{nid}/{}", f.file_name().to_string_lossy());
            if let Ok(s) = serde_json::from_str::<Snapshot>(&text) {
                out.push(Entry {
                    file,
                    node_id: s.state.node_id.clone(),
                    label: s.label,
                    read_at: s.state.read_at.clone(),
                    name: s.state.owner["long_name"].as_str().unwrap_or("").to_string(),
                    system: "meshtastic".into(),
                });
            } else if let Ok(s) = serde_json::from_str::<McSnapshot>(&text) {
                out.push(Entry {
                    file,
                    node_id: s.meshcore.node_id.clone(),
                    label: s.label,
                    read_at: s.meshcore.read_at.clone(),
                    name: s.meshcore.settings.get("name").cloned().unwrap_or_default(),
                    system: "meshcore".into(),
                });
            }
        }
    }
    out.sort_by(|a, b| b.read_at.cmp(&a.read_at));
    Ok(out)
}

fn read_snapshot(data: &Path, file: &str) -> Result<String> {
    if file.contains("..") || file.starts_with('/') || file.contains('\\') {
        bail!("Bad snapshot name");
    }
    fs::read_to_string(root(data).join(file)).context("Snapshot not found")
}

pub fn load(data: &Path, file: &str) -> Result<Snapshot> {
    Ok(serde_json::from_str(&read_snapshot(data, file)?)?)
}

pub fn load_mc(data: &Path, file: &str) -> Result<McSnapshot> {
    Ok(serde_json::from_str(&read_snapshot(data, file)?)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn save_list_load() {
        let d = std::env::temp_dir().join(format!("forge-snap-{}", std::process::id()));
        let mut st = RadioState::default();
        st.node_id = "!a1b2c3d4".into();
        st.read_at = "2026-11-20T09:41:00".into();
        st.owner = serde_json::json!({"long_name": "Base Camp 1"});
        save(&d, &st, "Read on the bench").unwrap();
        let l = list(&d, Some("!a1b2c3d4")).unwrap();
        assert_eq!(l.len(), 1);
        assert_eq!(l[0].name, "Base Camp 1");
        assert_eq!(load(&d, &l[0].file).unwrap().label, "Read on the bench");
        assert!(load(&d, "../x").is_err());
        let _ = fs::remove_dir_all(&d);
    }
}
