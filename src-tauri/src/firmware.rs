//! The offline firmware library: packs on disk, checksums, and UF2 flashing by
//! copying to a board's USB drive.

use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

use anyhow::{anyhow, bail, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Pack {
    /// Folder holding manifest.json.
    pub root: PathBuf,
    /// "built-in" (shipped with the app) or "imported".
    pub source: String,
    pub manifest: Value,
}

/// Packs in the given folders, newest first. A folder may hold manifest.json
/// itself or have one pack per sub-folder.
pub fn packs(dirs: &[(PathBuf, &str)]) -> Vec<Pack> {
    let mut out = Vec::new();
    for (dir, source) in dirs {
        let mut candidates = vec![dir.clone()];
        if let Ok(rd) = fs::read_dir(dir) {
            candidates.extend(rd.flatten().map(|e| e.path()).filter(|p| p.is_dir()));
        }
        for c in candidates {
            let m = c.join("manifest.json");
            if let Ok(text) = fs::read_to_string(&m) {
                if let Ok(mut manifest) = serde_json::from_str::<Value>(&text) {
                    describe_boards(&c, &mut manifest);
                    out.push(Pack { root: c, source: source.to_string(), manifest });
                }
            }
        }
    }
    out.sort_by(|a, b| b.manifest["created"].as_str().cmp(&a.manifest["created"].as_str()));
    out
}

/// Copy each Meshtastic board's hardware model and update-mode need from its
/// .mt.json into the target, so the app can match a radio to its firmware.
/// Packs built after this was added already carry them.
fn describe_boards(root: &Path, manifest: &mut Value) {
    for s in manifest["systems"].as_array_mut().into_iter().flatten() {
        if s["system"] != "meshtastic" {
            continue;
        }
        for t in s["targets"].as_array_mut().into_iter().flatten() {
            if t.get("hw_model_slug").is_some() {
                continue;
            }
            let Some(meta) = t["meta"].as_str().and_then(|m| file_in(root, m).ok()) else { continue };
            let Ok(m) = fs::read_to_string(meta).map(|x| serde_json::from_str::<Value>(&x).unwrap_or(Value::Null)) else { continue };
            if let Some(slug) = m["hwModelSlug"].as_str() {
                t["hw_model_slug"] = Value::from(slug);
            }
            if let Some(d) = m["requiresDfu"].as_bool() {
                t["requires_dfu"] = Value::from(d);
            }
        }
    }
}

/// Resolve a pack-relative file path, refusing anything that leaves the pack.
pub fn file_in(pack_root: &Path, rel: &str) -> Result<PathBuf> {
    let p = Path::new(rel);
    if p.is_absolute() || p.components().any(|c| matches!(c, std::path::Component::ParentDir)) {
        bail!("Bad file path in firmware pack: {rel}");
    }
    Ok(pack_root.join(p))
}

pub fn sha256_file(p: &Path) -> Result<String> {
    let mut f = fs::File::open(p).with_context(|| format!("open {}", p.display()))?;
    let mut h = Sha256::new();
    let mut buf = vec![0u8; 1 << 20];
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
    }
    Ok(hex::encode(h.finalize()))
}

/// Check one file against the checksum the manifest recorded.
pub fn verify_file(pack_root: &Path, rel: &str, expected: &str) -> Result<PathBuf> {
    let p = file_in(pack_root, rel)?;
    let got = sha256_file(&p)?;
    if !got.eq_ignore_ascii_case(expected) {
        bail!("{rel} doesn't match its checksum. The pack may be damaged; import it again.");
    }
    Ok(p)
}

#[derive(Debug, Clone, Serialize)]
pub struct Uf2Drive {
    pub path: PathBuf,
    pub name: String,
    pub board: Option<String>,
}

/// Mounted drives that look like a UF2 bootloader (they hold INFO_UF2.TXT).
/// nRF52 and RP2040 boards show up like this after a double-tap of reset.
pub fn uf2_drives() -> Vec<Uf2Drive> {
    let mut roots: Vec<PathBuf> = Vec::new();
    if cfg!(target_os = "macos") {
        roots.extend(list_dir("/Volumes"));
    } else if cfg!(target_os = "windows") {
        roots.extend((b'D'..=b'Z').map(|c| PathBuf::from(format!("{}:\\", c as char))));
    } else {
        let user = std::env::var("USER").unwrap_or_default();
        for base in [format!("/media/{user}"), format!("/run/media/{user}"), "/media".into(), "/mnt".into()] {
            roots.extend(list_dir(&base));
        }
    }
    roots
        .into_iter()
        .filter_map(|r| {
            let info = fs::read_to_string(r.join("INFO_UF2.TXT")).ok()?;
            let board = info
                .lines()
                .find_map(|l| l.strip_prefix("Board-ID:").or_else(|| l.strip_prefix("Model:")))
                .map(|s| s.trim().to_string());
            Some(Uf2Drive { name: r.file_name().map(|n| n.to_string_lossy().into()).unwrap_or_default(), path: r, board })
        })
        .collect()
}

fn list_dir(p: &str) -> Vec<PathBuf> {
    fs::read_dir(p).map(|rd| rd.flatten().map(|e| e.path()).collect()).unwrap_or_default()
}

/// Flash a UF2 board: verify the file, then copy it onto the board's drive.
/// The board reboots into the new firmware by itself when the copy finishes.
pub fn flash_uf2(pack_root: &Path, rel: &str, sha: &str, drive: &Path) -> Result<()> {
    if !rel.ends_with(".uf2") {
        bail!("That file isn't a UF2 firmware file");
    }
    if !drive.join("INFO_UF2.TXT").exists() {
        bail!("{} isn't a board in update mode. Double-tap the board's reset button and try again.", drive.display());
    }
    let src = verify_file(pack_root, rel, sha)?;
    let name = src.file_name().ok_or_else(|| anyhow!("bad file name"))?;
    match fs::copy(&src, drive.join(name)) {
        Ok(_) => Ok(()),
        // The board often reboots before the OS finishes closing the file.
        Err(e) if !drive.exists() => {
            let _ = e;
            Ok(())
        }
        Err(e) => Err(e).context("Couldn't copy the firmware to the board"),
    }
}

/// Unpack a firmware pack zip into `dest/<pack id>/` after checking every file.
pub fn import_zip(zip_path: &Path, dest: &Path) -> Result<PathBuf> {
    let f = fs::File::open(zip_path).context("open firmware pack")?;
    let mut z = zip::ZipArchive::new(f).context("That file isn't a firmware pack (not a zip)")?;
    let manifest: Value = {
        let mut m = z
            .by_name("firmware/manifest.json")
            .map_err(|_| anyhow!("That zip has no firmware/manifest.json, so it isn't a Forge firmware pack"))?;
        let mut s = String::new();
        m.read_to_string(&mut s)?;
        serde_json::from_str(&s)?
    };
    let id = manifest["id"].as_str().unwrap_or("pack").replace(['/', '\\', '.'], "_");
    let root = dest.join(&id);
    let tmp = dest.join(format!(".{id}.importing"));
    let _ = fs::remove_dir_all(&tmp);
    fs::create_dir_all(&tmp)?;
    for i in 0..z.len() {
        let mut e = z.by_index(i)?;
        let Some(name) = e.enclosed_name() else { continue };
        let Ok(rel) = name.strip_prefix("firmware") else { continue };
        let out = tmp.join(rel);
        if e.is_dir() {
            fs::create_dir_all(&out)?;
            continue;
        }
        if let Some(parent) = out.parent() {
            fs::create_dir_all(parent)?;
        }
        let mut w = fs::File::create(&out)?;
        std::io::copy(&mut e, &mut w)?;
    }
    for (rel, sha) in manifest_files(&manifest) {
        verify_file(&tmp, &rel, &sha)?;
    }
    let _ = fs::remove_dir_all(&root);
    fs::rename(&tmp, &root)?;
    Ok(root)
}

/// Every (file, sha256) the manifest lists.
pub fn manifest_files(m: &Value) -> Vec<(String, String)> {
    let mut out = Vec::new();
    for s in m["systems"].as_array().into_iter().flatten() {
        let lists = s["targets"].as_array().into_iter().flatten().flat_map(|t| t["files"].as_array().into_iter().flatten());
        let shared = s["shared"].as_array().into_iter().flatten();
        for f in lists.chain(shared) {
            if let (Some(file), Some(sha)) = (f["file"].as_str(), f["sha256"].as_str()) {
                out.push((file.to_string(), sha.to_string()));
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_paths_that_leave_the_pack() {
        assert!(file_in(Path::new("/p"), "../etc/passwd").is_err());
        assert!(file_in(Path::new("/p"), "/etc/passwd").is_err());
        assert!(file_in(Path::new("/p"), "meshcore/1.18.0/x.uf2").is_ok());
    }

    #[test]
    fn checksum_mismatch_is_reported() {
        let d = std::env::temp_dir().join(format!("forge-test-{}", std::process::id()));
        fs::create_dir_all(&d).unwrap();
        fs::write(d.join("a.bin"), b"hello").unwrap();
        let good = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";
        assert!(verify_file(&d, "a.bin", good).is_ok());
        assert!(verify_file(&d, "a.bin", &"0".repeat(64)).is_err());
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn copies_board_models_from_meta_files() {
        let d = std::env::temp_dir().join(format!("forge-meta-{}", std::process::id()));
        fs::create_dir_all(d.join("mt")).unwrap();
        fs::write(d.join("mt/x.mt.json"), r#"{"hwModelSlug":"TRACKER_T1000_E","requiresDfu":true}"#).unwrap();
        let mut m = serde_json::json!({"systems": [{"system": "meshtastic", "targets": [{"board": "tracker-t1000-e", "meta": "mt/x.mt.json"}]}]});
        describe_boards(&d, &mut m);
        assert_eq!(m["systems"][0]["targets"][0]["hw_model_slug"], "TRACKER_T1000_E");
        assert_eq!(m["systems"][0]["targets"][0]["requires_dfu"], true);
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn lists_manifest_files() {
        let m = serde_json::json!({"systems": [{"targets": [{"files": [{"file": "a", "sha256": "1"}]}], "shared": [{"file": "b", "sha256": "2"}]}]});
        assert_eq!(manifest_files(&m), vec![("a".into(), "1".into()), ("b".into(), "2".into())]);
    }
}
