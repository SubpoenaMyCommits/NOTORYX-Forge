//! New firmware packs, and the steps that put a board into update mode.
//!
//! Forge never needs the internet to program or flash a radio. When it is
//! online it can look for a newer firmware pack: a daily job on the releases
//! project (GitLab) builds one whenever Meshtastic or MeshCore publish new
//! firmware, and describes it in `latest.json`. Forge downloads that one zip, checks its
//! size and SHA-256 against `latest.json`, then imports it like a pack from a
//! USB stick (which checks every file inside again).

use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use anyhow::{anyhow, bail, Context, Result};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::firmware;

/// Where Forge looks for the newest pack: a generic package in the public
/// releases project on GitLab (notoryx1/notoryx-forge-releases).
pub const LATEST_URL: &str = "https://gitlab.com/api/v4/projects/89744506/packages/generic/firmware/latest/latest.json";
/// Packs are only ever downloaded from that project's firmware-pack packages.
const DOWNLOAD_PREFIX: &str = "https://gitlab.com/api/v4/projects/89744506/packages/generic/firmware-pack/";
/// A pack is a few hundred MB; refuse anything absurd.
const MAX_PACK: u64 = 3 << 30;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct LatestSystem {
    pub system: String,
    pub version: String,
    #[serde(default)]
    pub channel: String,
}

/// What `latest.json` says about the newest pack.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Latest {
    pub format: u32,
    pub pack_id: String,
    pub created: String,
    pub systems: Vec<LatestSystem>,
    pub url: String,
    pub size: u64,
    pub sha256: String,
}

fn agent() -> ureq::Agent {
    ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(8))
        .timeout_read(Duration::from_secs(60))
        .user_agent(concat!("NOTORYX-Forge/", env!("CARGO_PKG_VERSION")))
        .build()
}

/// Check that `latest.json` describes a pack Forge will accept.
pub fn validate(l: &Latest) -> Result<()> {
    if l.format != 1 {
        bail!("This Forge is too old for the newest firmware pack (format {}). Update Forge itself.", l.format);
    }
    if !l.url.starts_with(DOWNLOAD_PREFIX) || l.url.contains("..") || !l.url.ends_with(".zip") {
        bail!("The firmware pack address isn't on the Forge releases page; Forge won't download it.");
    }
    if l.size == 0 || l.size > MAX_PACK {
        bail!("The firmware pack size ({} bytes) doesn't look right.", l.size);
    }
    if l.sha256.len() != 64 || !l.sha256.chars().all(|c| c.is_ascii_hexdigit()) {
        bail!("The firmware pack checksum is missing or malformed.");
    }
    Ok(())
}

/// Fetch and check `latest.json`. Needs the internet; nothing is downloaded but this small file.
pub fn check_latest() -> Result<Latest> {
    let body = agent()
        .get(LATEST_URL)
        .call()
        .map_err(|e| anyhow!("Couldn't reach the Forge releases page ({e}). Are you online?"))?
        .into_string()?;
    let l: Latest = serde_json::from_str(&body).context("latest.json isn't valid")?;
    validate(&l)?;
    Ok(l)
}

#[derive(Debug, Clone, Serialize)]
pub struct DownloadProgress {
    pub done: u64,
    pub total: u64,
    pub stage: String,
}

/// Download the pack described by `l` into `dest` (the imported-packs folder),
/// verify it, and import it. Returns the new pack folder.
pub fn download_pack(l: &Latest, dest: &Path, progress: &mut dyn FnMut(DownloadProgress)) -> Result<PathBuf> {
    validate(l)?;
    fs::create_dir_all(dest)?;
    let part = dest.join(".download.zip.part");
    let _ = fs::remove_file(&part);
    let resp = agent()
        .get(&l.url)
        .call()
        .map_err(|e| anyhow!("Couldn't download the firmware pack ({e})"))?;
    let mut r = resp.into_reader().take(l.size + 1);
    let mut f = fs::File::create(&part)?;
    let mut h = Sha256::new();
    let mut buf = vec![0u8; 1 << 20];
    let mut done = 0u64;
    let mut last = Instant::now();
    loop {
        let n = r.read(&mut buf).context("The download stopped part-way")?;
        if n == 0 {
            break;
        }
        f.write_all(&buf[..n])?;
        h.update(&buf[..n]);
        done += n as u64;
        if last.elapsed() > Duration::from_millis(250) {
            progress(DownloadProgress { done, total: l.size, stage: "downloading".into() });
            last = Instant::now();
        }
    }
    f.sync_all()?;
    drop(f);
    let got = hex::encode(h.finalize());
    if done != l.size || !got.eq_ignore_ascii_case(&l.sha256) {
        let _ = fs::remove_file(&part);
        bail!("The downloaded pack doesn't match its checksum, so Forge threw it away. Try again later.");
    }
    progress(DownloadProgress { done, total: l.size, stage: "checking".into() });
    let res = firmware::import_zip(&part, dest);
    let _ = fs::remove_file(&part);
    let root = res?;
    progress(DownloadProgress { done, total: l.size, stage: "done".into() });
    Ok(root)
}

/// Ask an nRF52 or RP2040 board running Arduino-based firmware (MeshCore,
/// Meshtastic) to restart into its UF2 bootloader: open the port at 1200 baud
/// and close it again. Boards that don't support it simply ignore it.
pub fn touch_1200(port: &str) -> Result<()> {
    let p = serialport::new(port, 1200)
        .timeout(Duration::from_millis(200))
        .open()
        .with_context(|| format!("Couldn't open {port}"))?;
    std::thread::sleep(Duration::from_millis(150));
    drop(p);
    Ok(())
}

/// Wait for a UF2 drive that wasn't there before (`before` holds the paths
/// mounted when the board was asked to switch).
pub fn wait_new_uf2(before: &[PathBuf], wait: Duration) -> Option<firmware::Uf2Drive> {
    let until = Instant::now() + wait;
    while Instant::now() < until {
        if let Some(d) = firmware::uf2_drives().into_iter().find(|d| !before.contains(&d.path)) {
            return Some(d);
        }
        std::thread::sleep(Duration::from_millis(500));
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn good() -> Latest {
        Latest {
            format: 1,
            pack_id: "meshtastic-2.7.26-meshcore-1.18.0".into(),
            created: "2026-11-23T00:00:00+00:00".into(),
            systems: vec![],
            url: format!("{DOWNLOAD_PREFIX}meshtastic-2.7.26-meshcore-1.18.0/NOTORYX-Forge-firmware-pack.zip"),
            size: 590_000_000,
            sha256: "a".repeat(64),
        }
    }

    #[test]
    fn accepts_a_pack_on_the_releases_page() {
        assert!(validate(&good()).is_ok());
    }

    #[test]
    fn refuses_packs_from_anywhere_else() {
        let mut l = good();
        l.url = "https://example.com/NOTORYX-Forge-firmware-pack.zip".into();
        assert!(validate(&l).is_err());
        // The old GitHub releases page is gone; packs never come from there now.
        l.url = "https://github.com/TheLogsAreScreaming/NOTORYX-Forge-Releases/releases/download/x/NOTORYX-Forge-firmware-pack.zip".into();
        assert!(validate(&l).is_err());
        let mut l = good();
        l.url = format!("{DOWNLOAD_PREFIX}../../evil/x.zip");
        assert!(validate(&l).is_err());
    }

    #[test]
    fn refuses_bad_sizes_checksums_and_formats() {
        let mut l = good();
        l.size = 0;
        assert!(validate(&l).is_err());
        let mut l = good();
        l.sha256 = "xyz".into();
        assert!(validate(&l).is_err());
        let mut l = good();
        l.format = 2;
        assert!(validate(&l).unwrap_err().to_string().contains("too old"));
    }
}
