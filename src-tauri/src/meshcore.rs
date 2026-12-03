//! MeshCore radios over USB serial.
//!
//! Two kinds of firmware answer differently:
//!  * Companion firmware talks binary frames: Forge sends `<` + u16 length (LE)
//!    + payload, the radio answers `>` + u16 length + payload. Settings shared
//!    with the other firmware are read and written through its CLI frame
//!    (CMD_RUN_CLI_COMMAND, protocol v14+); channels, location and the
//!    Bluetooth PIN have their own frames.
//!  * Repeater, room-server and sensor firmware has a text command line:
//!    `get <key>` / `set <key> <value>` ending in `\r`, answered `  -> <reply>`.
//!
//! The same review-then-verify flow as Meshtastic: read everything, plan only
//! the differences, write, read back and compare.

use std::collections::BTreeMap;
use std::time::{Duration, Instant};

use anyhow::{anyhow, bail, Result};
use serde::{Deserialize, Serialize};

use crate::link::{open_wire, Target, Wire};

const CMD_APP_START: u8 = 1;
const CMD_SET_ADVERT_LATLON: u8 = 14;
const CMD_REBOOT: u8 = 19;
pub(crate) const CMD_DEVICE_QUERY: u8 = 22;
const CMD_GET_CHANNEL: u8 = 31;
const CMD_SET_CHANNEL: u8 = 32;
const CMD_SET_DEVICE_PIN: u8 = 37;
const CMD_RUN_CLI_COMMAND: u8 = 66;

const RESP_OK: u8 = 0;
const RESP_ERR: u8 = 1;
const RESP_SELF_INFO: u8 = 5;
const RESP_DEVICE_INFO: u8 = 13;
const RESP_CHANNEL_INFO: u8 = 18;
const RESP_CLI_REPLY: u8 = 29;

/// The protocol version Forge speaks to companion firmware.
pub(crate) const APP_PROTOCOL: u8 = 3;
/// Companion firmware needs this protocol version for CLI frames.
const MIN_CLI_PROTOCOL: u8 = 14;

/// One setting Forge reads and writes with `get`/`set`.
#[derive(Debug, Clone, Copy)]
pub struct Key {
    pub key: &'static str,
    /// Read-only keys are shown but never written.
    pub read_only: bool,
    /// Secret keys never go into the log.
    pub secret: bool,
    pub companion: bool,
    pub cli: bool,
}

const fn k(key: &'static str, companion: bool, cli: bool) -> Key {
    Key { key, read_only: false, secret: false, companion, cli }
}

/// Every setting Forge handles, and which firmware has it.
pub const KEYS: &[Key] = &[
    k("name", true, true),
    k("radio", true, true),
    k("tx", true, true),
    k("af", true, true),
    k("rxdelay", true, true),
    k("txdelay", true, true),
    k("direct.txdelay", true, true),
    k("int.thresh", true, true),
    k("agc.reset.interval", true, true),
    k("multi.acks", true, true),
    k("path.hash.mode", true, true),
    k("dutycycle", true, true),
    k("tz.offset", true, false),
    k("lat", false, true),
    k("lon", false, true),
    k("repeat", false, true),
    k("advert.interval", false, true),
    k("flood.advert.interval", false, true),
    k("flood.max", false, true),
    k("owner.info", false, true),
    k("loop.detect", false, true),
    k("allow.read.only", false, true),
    Key { key: "guest.password", read_only: false, secret: true, companion: false, cli: true },
    Key { key: "role", read_only: true, secret: false, companion: false, cli: true },
    Key { key: "public.key", read_only: true, secret: false, companion: false, cli: true },
];

pub fn key(name: &str) -> Option<&'static Key> {
    KEYS.iter().find(|k| k.key == name)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct McChannel {
    pub index: u8,
    pub name: String,
    /// 128-bit channel key, base64.
    pub secret: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct McState {
    /// "companion", or the role a command-line radio reports ("repeater", "room_server", "sensor").
    pub kind: String,
    pub target: Option<Target>,
    pub read_at: String,
    /// First 8 hex digits of the public key, like the MeshCore apps show.
    pub node_id: String,
    pub public_key: String,
    pub firmware: String,
    pub build_date: String,
    pub board: String,
    pub protocol: u8,
    pub settings: BTreeMap<String, String>,
    pub channels: Vec<McChannel>,
    pub max_channels: u8,
    /// Companion only: advert location (degrees) and Bluetooth PIN (0 = random each pairing).
    pub lat: Option<f64>,
    pub lon: Option<f64>,
    pub ble_pin: Option<u32>,
    pub max_tx: Option<i8>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct McPlan {
    #[serde(default)]
    pub settings: BTreeMap<String, String>,
    #[serde(default)]
    pub channels: Vec<McChannel>,
    #[serde(default)]
    pub lat: Option<f64>,
    #[serde(default)]
    pub lon: Option<f64>,
    #[serde(default)]
    pub ble_pin: Option<u32>,
    /// Command-line radios only: the admin password. Write-only; it can't be read back.
    #[serde(default)]
    pub admin_password: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct McChange {
    pub path: String,
    pub from: String,
    pub to: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct McWriteResult {
    pub written: usize,
    pub verified: bool,
    pub mismatches: Vec<McChange>,
    pub after: Option<McState>,
    /// Radio settings only take effect after a restart.
    pub restarted: bool,
}

type Log<'a> = &'a (dyn Fn(&str, &str) + Sync);

pub struct McSession {
    pub target: Target,
    wire: Option<Box<dyn Wire>>,
    buf: Vec<u8>,
    text: Vec<u8>,
    frames: std::collections::VecDeque<Vec<u8>>,
    lines: std::collections::VecDeque<String>,
    companion: Option<bool>,
    pub state: Option<McState>,
}

fn b64(b: &[u8]) -> String {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD.encode(b)
}

fn unb64(s: &str) -> Result<Vec<u8>> {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD.decode(s.trim()).map_err(|_| anyhow!("That channel key isn't valid base64"))
}

fn cstr(b: &[u8]) -> String {
    let end = b.iter().position(|&c| c == 0).unwrap_or(b.len());
    String::from_utf8_lossy(&b[..end]).trim().to_string()
}

/// The value part of a CLI reply ("> 915.0" -> "915.0"), or None for errors.
pub fn reply_value(reply: &str) -> Option<String> {
    let r = reply.trim();
    // Companion replies may echo a "xx|" prefix; Forge never sends one.
    let r = r.strip_prefix('>').map(str::trim)?;
    Some(r.to_string())
}

/// Whether a `set` reply means the radio accepted it.
pub fn reply_ok(reply: &str) -> bool {
    let r = reply.trim().to_ascii_lowercase();
    !(r.is_empty() || r.contains("error") || r.contains("unknown") || r.contains("invalid") || r.contains("must be") || r.starts_with("??"))
}

/// Compare a planned value with what the radio reports. Numbers (and lists of
/// numbers like "915.000,250.000,10,5") compare by value, on/off ignores case.
pub fn same_value(a: &str, b: &str) -> bool {
    let (a, b) = (a.trim(), b.trim());
    if a.eq_ignore_ascii_case(b) {
        return true;
    }
    let nums = |s: &str| s.split(',').map(|p| p.trim().parse::<f64>()).collect::<Result<Vec<_>, _>>();
    match (nums(a), nums(b)) {
        (Ok(x), Ok(y)) if x.len() == y.len() => x.iter().zip(&y).all(|(p, q)| (p - q).abs() < 0.0015),
        _ => false,
    }
}

impl McSession {
    pub fn new(target: Target) -> Self {
        McSession {
            target,
            wire: None,
            buf: Vec::new(),
            text: Vec::new(),
            frames: Default::default(),
            lines: Default::default(),
            companion: None,
            state: None,
        }
    }

    pub fn close(&mut self) {
        self.wire = None;
    }

    fn wire(&mut self) -> Result<&mut Box<dyn Wire>> {
        if self.wire.is_none() {
            self.wire = Some(open_wire(&self.target)?);
        }
        Ok(self.wire.as_mut().unwrap())
    }

    fn send_frame(&mut self, payload: &[u8]) -> Result<()> {
        let mut out = vec![b'<', (payload.len() & 0xff) as u8, (payload.len() >> 8) as u8];
        out.extend_from_slice(payload);
        let w = self.wire()?;
        w.write_all(&out)?;
        w.flush()?;
        Ok(())
    }

    fn send_line(&mut self, line: &str) -> Result<()> {
        let w = self.wire()?;
        w.write_all(line.as_bytes())?;
        w.write_all(b"\r")?;
        w.flush()?;
        Ok(())
    }

    /// Read whatever has arrived, splitting `>` frames from text lines.
    fn pump(&mut self, wait: Duration) -> Result<()> {
        let w = self.wire()?;
        w.set_wait(wait.max(Duration::from_millis(10)))?;
        let mut b = [0u8; 1024];
        match w.read(&mut b) {
            Ok(0) => bail!("The radio closed the connection"),
            Ok(n) => self.buf.extend_from_slice(&b[..n]),
            Err(e) if matches!(e.kind(), std::io::ErrorKind::TimedOut | std::io::ErrorKind::WouldBlock) => {}
            Err(e) => return Err(anyhow!(e).context("Lost the connection to the radio")),
        }
        loop {
            // A `>` frame, but only from companion firmware (or while still finding out).
            if self.companion != Some(false) && self.buf.first() == Some(&b'>') {
                if self.buf.len() < 3 {
                    break;
                }
                let len = self.buf[1] as usize | (self.buf[2] as usize) << 8;
                if (1..=300).contains(&len) {
                    if self.buf.len() < 3 + len {
                        break; // wait for the rest
                    }
                    let f = self.buf[3..3 + len].to_vec();
                    self.buf.drain(..3 + len);
                    self.frames.push_back(f);
                    continue;
                }
            }
            let Some(&c) = self.buf.first() else { break };
            self.buf.remove(0);
            if c == b'\n' {
                let line = String::from_utf8_lossy(&self.text).trim_end_matches('\r').to_string();
                self.text.clear();
                self.lines.push_back(line);
            } else {
                self.text.push(c);
                if self.text.len() > 600 {
                    self.text.clear();
                }
            }
        }
        Ok(())
    }

    fn next_frame(&mut self, wait: Duration) -> Result<Option<Vec<u8>>> {
        let until = Instant::now() + wait;
        loop {
            if let Some(f) = self.frames.pop_front() {
                return Ok(Some(f));
            }
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Ok(None);
            }
            self.pump(left.min(Duration::from_millis(200)))?;
        }
    }

    /// Send a frame and wait for the reply with one of the given codes,
    /// skipping pushes (codes 0x80+) and anything else unexpected.
    fn request(&mut self, payload: &[u8], want: &[u8], wait: Duration) -> Result<Vec<u8>> {
        self.send_frame(payload)?;
        let until = Instant::now() + wait;
        loop {
            let left = until.saturating_duration_since(Instant::now());
            let Some(f) = self.next_frame(left)? else {
                bail!("The radio didn't answer");
            };
            if want.contains(&f[0]) {
                return Ok(f);
            }
        }
    }

    /// Run one command-line command and return its reply text.
    fn cli(&mut self, cmd: &str) -> Result<String> {
        if self.companion == Some(true) {
            let mut p = vec![CMD_RUN_CLI_COMMAND];
            p.extend_from_slice(cmd.as_bytes());
            let f = self.request(&p, &[RESP_CLI_REPLY, RESP_ERR], Duration::from_secs(4))?;
            if f[0] == RESP_ERR {
                bail!("The radio refused \"{}\"", cmd.split(' ').take(2).collect::<Vec<_>>().join(" "));
            }
            return Ok(String::from_utf8_lossy(&f[1..]).to_string());
        }
        self.lines.clear();
        self.send_line(cmd)?;
        let until = Instant::now() + Duration::from_secs(4);
        loop {
            while let Some(l) = self.lines.pop_front() {
                if let Some(r) = l.strip_prefix("  -> ") {
                    return Ok(r.to_string());
                }
            }
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                bail!("The radio didn't answer \"{}\"", cmd.split(' ').take(2).collect::<Vec<_>>().join(" "));
            }
            self.pump(left.min(Duration::from_millis(200)))?;
        }
    }

    /// Find out which firmware is on the port. Companion first (it ignores
    /// text), then the command line (it ignores a lone frame with no `\r`).
    fn detect(&mut self, log: Log) -> Result<()> {
        if self.companion.is_some() {
            return Ok(());
        }
        // Listen first, sending nothing. Opening the port restarts many ESP32
        // boards; if the chip's boot text shows up, wait until it goes quiet.
        let start = Instant::now();
        let mut heard: Vec<String> = Vec::new();
        let mut last_text = start;
        let mut booting = false;
        loop {
            let before = self.lines.len() + self.text.len();
            self.pump(Duration::from_millis(200))?;
            if self.lines.len() + self.text.len() != before {
                last_text = Instant::now();
            }
            heard.extend(self.lines.drain(..));
            booting = booting || heard.iter().any(|l| l.starts_with("ESP-ROM") || l.starts_with("rst:"));
            let quiet = last_text.elapsed() > Duration::from_millis(if booting { 2500 } else { 1200 });
            if (quiet && start.elapsed() > Duration::from_millis(1200)) || start.elapsed() > Duration::from_secs(10) {
                break;
            }
        }
        self.text.clear();
        if heard.iter().any(|l| l.to_ascii_lowercase().contains("waiting for download")) {
            bail!(crate::meshtastic::update_mode_msg(&self.target.label()));
        }
        self.companion = None;
        for _ in 0..3 {
            if self.request(&[CMD_DEVICE_QUERY, APP_PROTOCOL], &[RESP_DEVICE_INFO], Duration::from_millis(2000)).is_ok() {
                self.companion = Some(true);
                log("read", "MeshCore companion firmware");
                return Ok(());
            }
            // Command-line firmware echoes every byte it gets; companion firmware never does.
            if !self.text.is_empty() || !self.lines.is_empty() {
                break;
            }
        }
        self.companion = Some(false);
        self.buf.clear();
        self.text.clear();
        // Clear any half-typed line, then ask for the version.
        self.send_line("")?;
        std::thread::sleep(Duration::from_millis(300));
        self.pump(Duration::from_millis(100))?;
        match self.cli("ver") {
            Ok(v) if !v.trim().is_empty() => {
                log("read", &format!("MeshCore command line: {v}"));
                Ok(())
            }
            _ => {
                self.companion = None;
                bail!(
                    "{} doesn't look like a MeshCore radio: it didn't answer as companion or command-line firmware. \
                     If it runs Meshtastic, switch to Meshtastic at the top.",
                    self.target.label()
                )
            }
        }
    }

    pub fn read(&mut self, log: Log) -> Result<McState> {
        let started = Instant::now();
        self.detect(log)?;
        let mut st = McState { target: Some(self.target.clone()), ..Default::default() };
        if self.companion == Some(true) {
            let di = self.request(&[CMD_DEVICE_QUERY, APP_PROTOCOL], &[RESP_DEVICE_INFO], Duration::from_secs(3))?;
            st.kind = "companion".into();
            st.protocol = di[1];
            if di.len() >= 80 {
                st.max_channels = di[3];
                st.ble_pin = Some(u32::from_le_bytes(di[4..8].try_into()?));
                st.build_date = cstr(&di[8..20]);
                st.board = cstr(&di[20..60]);
                st.firmware = cstr(&di[60..80]);
            }
            let mut start = vec![CMD_APP_START, 0, 0, 0, 0, 0, 0, 0];
            start.extend_from_slice(b"NOTORYX Forge");
            let si = self.request(&start, &[RESP_SELF_INFO], Duration::from_secs(3))?;
            if si.len() < 58 {
                bail!("The radio's self-description was too short");
            }
            st.max_tx = Some(si[3] as i8);
            st.public_key = hex::encode(&si[4..36]);
            st.lat = Some(i32::from_le_bytes(si[36..40].try_into()?) as f64 / 1e6);
            st.lon = Some(i32::from_le_bytes(si[40..44].try_into()?) as f64 / 1e6);
            if st.protocol < MIN_CLI_PROTOCOL {
                bail!("This MeshCore firmware is too old for Forge (protocol {}). Update it from the Firmware tab first.", st.protocol);
            }
            for i in 0..st.max_channels {
                let f = self.request(&[CMD_GET_CHANNEL, i], &[RESP_CHANNEL_INFO, RESP_ERR], Duration::from_secs(3))?;
                if f[0] != RESP_CHANNEL_INFO || f.len() < 50 {
                    break;
                }
                st.channels.push(McChannel { index: f[1], name: cstr(&f[2..34]), secret: b64(&f[34..50]) });
            }
        } else {
            st.kind = "cli".into();
            let v = self.cli("ver")?;
            let (fw, date) = v.split_once(" (Build: ").unwrap_or((v.as_str(), ""));
            st.firmware = fw.trim().into();
            st.build_date = date.trim_end_matches(')').into();
            st.board = self.cli("board").unwrap_or_default().trim().into();
        }
        let companion = self.companion == Some(true);
        for k in KEYS.iter().filter(|k| if companion { k.companion } else { k.cli }) {
            match self.cli(&format!("get {}", k.key)) {
                Ok(r) => {
                    if let Some(v) = reply_value(&r) {
                        st.settings.insert(k.key.into(), v);
                    }
                }
                Err(e) => log("info", &format!("{} not read: {e}", k.key)),
            }
        }
        if !companion {
            if let Some(role) = st.settings.get("role") {
                st.kind = role.to_ascii_lowercase().replace(' ', "_");
            }
            st.public_key = st.settings.get("public.key").cloned().unwrap_or_default().to_ascii_lowercase();
        }
        st.node_id = st.public_key.chars().take(8).collect();
        st.read_at = chrono::Local::now().to_rfc3339();
        log(
            "read",
            &format!(
                "MeshCore {}: {} settings, {} channels — {:.1} s",
                st.kind,
                st.settings.len(),
                st.channels.len(),
                started.elapsed().as_secs_f32()
            ),
        );
        self.state = Some(st.clone());
        Ok(st)
    }

    pub fn changes(&self, plan: &McPlan) -> Result<Vec<McChange>> {
        let st = self.state.as_ref().ok_or_else(|| anyhow!("Read the radio first"))?;
        Ok(plan_changes(st, plan))
    }

    pub fn write(&mut self, plan: &McPlan, log: Log) -> Result<McWriteResult> {
        let before = self.state.clone().ok_or_else(|| anyhow!("Read the radio first"))?;
        let changes = plan_changes(&before, plan);
        if changes.is_empty() {
            return Ok(McWriteResult { written: 0, verified: true, mismatches: vec![], after: Some(before), restarted: false });
        }
        let companion = before.kind == "companion";
        check_plan(plan, companion)?;
        let mut written = 0;
        for (k, v) in &plan.settings {
            if before.settings.get(k).is_some_and(|b| same_value(b, v)) {
                continue;
            }
            let r = self.cli(&format!("set {k} {v}"))?;
            if !reply_ok(&r) {
                bail!("The radio refused {k}: {}", r.trim());
            }
            log("write", &format!("Set {k}"));
            written += 1;
        }
        if let Some(pw) = &plan.admin_password {
            let r = self.cli(&format!("password {pw}"))?;
            if !reply_ok(&r) {
                bail!("The radio refused the new admin password: {}", r.trim());
            }
            log("write", "Set the admin password");
            written += 1;
        }
        if companion {
            for c in &plan.channels {
                if before.channels.iter().any(|b| b == c) {
                    continue;
                }
                let key = unb64(&c.secret)?;
                let mut p = vec![CMD_SET_CHANNEL, c.index];
                let mut name = [0u8; 32];
                let nb = c.name.as_bytes();
                name[..nb.len().min(31)].copy_from_slice(&nb[..nb.len().min(31)]);
                p.extend_from_slice(&name);
                p.extend_from_slice(&key);
                let f = self.request(&p, &[RESP_OK, RESP_ERR], Duration::from_secs(4))?;
                if f[0] != RESP_OK {
                    bail!("The radio refused channel {}", c.index);
                }
                log("write", &format!("Set channel {}", c.index));
                written += 1;
            }
            if let (Some(lat), Some(lon)) = (plan.lat, plan.lon) {
                if before.lat != Some(lat) || before.lon != Some(lon) {
                    let mut p = vec![CMD_SET_ADVERT_LATLON];
                    p.extend_from_slice(&((lat * 1e6).round() as i32).to_le_bytes());
                    p.extend_from_slice(&((lon * 1e6).round() as i32).to_le_bytes());
                    let f = self.request(&p, &[RESP_OK, RESP_ERR], Duration::from_secs(4))?;
                    if f[0] != RESP_OK {
                        bail!("The radio refused the location");
                    }
                    written += 1;
                }
            }
            if let Some(pin) = plan.ble_pin {
                if before.ble_pin != Some(pin) {
                    let mut p = vec![CMD_SET_DEVICE_PIN];
                    p.extend_from_slice(&pin.to_le_bytes());
                    let f = self.request(&p, &[RESP_OK, RESP_ERR], Duration::from_secs(4))?;
                    if f[0] != RESP_OK {
                        bail!("The radio refused the Bluetooth PIN (use 0, or six digits)");
                    }
                    written += 1;
                }
            }
        }
        // Read back before any restart: the radio reports its saved settings.
        let after = self.read(log)?;
        let mismatches = verify(plan, &after);
        log(
            "verify",
            &if mismatches.is_empty() {
                format!("Read back {} of {} changes — matches", changes.len(), changes.len())
            } else {
                format!("{} change(s) didn't stick", mismatches.len())
            },
        );
        // Radio settings (frequency, bandwidth, spreading factor, coding rate) apply after a restart.
        let restart = plan.settings.get("radio").is_some_and(|r| !before.settings.get("radio").is_some_and(|b| same_value(b, r)));
        if restart && mismatches.is_empty() {
            // Give the radio a moment to finish saving to flash before it restarts.
            std::thread::sleep(Duration::from_millis(1500));
            log("write", "Restarting the radio so the new radio settings take effect");
            if companion {
                let mut p = vec![CMD_REBOOT];
                p.extend_from_slice(b"reboot");
                let _ = self.send_frame(&p);
            } else {
                let _ = self.send_line("reboot");
            }
            std::thread::sleep(Duration::from_millis(300));
            self.close();
            self.companion = None;
        }
        let verified = mismatches.is_empty();
        Ok(McWriteResult { written, verified, mismatches, after: Some(after), restarted: restart && verified })
    }
}

/// Refuse plans that would write something Forge shouldn't.
pub fn check_plan(plan: &McPlan, companion: bool) -> Result<()> {
    for (k, v) in &plan.settings {
        let Some(def) = key(k) else { bail!("Forge doesn't know the setting {k}") };
        if def.read_only {
            bail!("{k} can't be changed");
        }
        if !(if companion { def.companion } else { def.cli }) {
            bail!("This radio doesn't have the setting {k}");
        }
        if v.contains('\r') || v.contains('\n') {
            bail!("{k} can't contain line breaks");
        }
    }
    if !companion && !plan.channels.is_empty() {
        bail!("Channels are only on companion radios");
    }
    for c in &plan.channels {
        if unb64(&c.secret)?.len() != 16 {
            bail!("MeshCore channel keys are 128-bit (16 bytes); channel {} isn't", c.index);
        }
        if c.name.len() > 31 {
            bail!("Channel {} name is longer than 31 bytes", c.index);
        }
    }
    if let Some(pin) = plan.ble_pin {
        if pin != 0 && !(100_000..=999_999).contains(&pin) {
            bail!("The Bluetooth PIN must be 0 (random) or six digits");
        }
    }
    if plan.admin_password.as_deref().is_some_and(|p| p.is_empty() || p.len() > 15 || p.contains(' ')) {
        bail!("The admin password must be 1 to 15 characters with no spaces");
    }
    Ok(())
}

pub fn plan_changes(st: &McState, plan: &McPlan) -> Vec<McChange> {
    let mut out = Vec::new();
    let secret = |k: &str| key(k).is_some_and(|d| d.secret);
    for (k, v) in &plan.settings {
        let was = st.settings.get(k).cloned().unwrap_or_default();
        if !same_value(&was, v) {
            let (from, to) = if secret(k) { ("<hidden>".into(), "<hidden>".into()) } else { (was, v.clone()) };
            out.push(McChange { path: k.clone(), from, to });
        }
    }
    if plan.admin_password.is_some() {
        out.push(McChange { path: "admin password".into(), from: "<hidden>".into(), to: "<hidden>".into() });
    }
    for c in &plan.channels {
        let was = st.channels.iter().find(|b| b.index == c.index);
        if was.map(|w| &w.name) != Some(&c.name) {
            out.push(McChange { path: format!("channel[{}].name", c.index), from: was.map(|w| w.name.clone()).unwrap_or_default(), to: c.name.clone() });
        }
        if was.map(|w| &w.secret) != Some(&c.secret) {
            out.push(McChange { path: format!("channel[{}].secret", c.index), from: "<hidden>".into(), to: "<hidden>".into() });
        }
    }
    if let (Some(lat), Some(lon)) = (plan.lat, plan.lon) {
        if st.lat != Some(lat) || st.lon != Some(lon) {
            out.push(McChange { path: "location".into(), from: format!("{:?},{:?}", st.lat, st.lon), to: format!("{lat},{lon}") });
        }
    }
    if let Some(pin) = plan.ble_pin {
        if st.ble_pin != Some(pin) {
            out.push(McChange { path: "ble_pin".into(), from: "<hidden>".into(), to: "<hidden>".into() });
        }
    }
    out
}

/// What the plan asked for that the radio doesn't report back.
pub fn verify(plan: &McPlan, after: &McState) -> Vec<McChange> {
    let mut out = Vec::new();
    for (k, v) in &plan.settings {
        let got = after.settings.get(k).cloned().unwrap_or_default();
        if !same_value(&got, v) {
            out.push(McChange { path: k.clone(), from: got, to: v.clone() });
        }
    }
    for c in &plan.channels {
        if after.channels.iter().find(|b| b.index == c.index) != Some(c) {
            out.push(McChange { path: format!("channel[{}]", c.index), from: "<different>".into(), to: c.name.clone() });
        }
    }
    if let (Some(lat), Some(lon)) = (plan.lat, plan.lon) {
        let near = |a: Option<f64>, b: f64| a.is_some_and(|a| (a - b).abs() < 2e-6);
        if !near(after.lat, lat) || !near(after.lon, lon) {
            out.push(McChange { path: "location".into(), from: format!("{:?},{:?}", after.lat, after.lon), to: format!("{lat},{lon}") });
        }
    }
    if let Some(pin) = plan.ble_pin {
        if after.ble_pin != Some(pin) {
            out.push(McChange { path: "ble_pin".into(), from: "<hidden>".into(), to: "<hidden>".into() });
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_cli_replies() {
        assert_eq!(reply_value("> 915.000,250.000,10,5").as_deref(), Some("915.000,250.000,10,5"));
        assert_eq!(reply_value("Unknown command"), None);
        assert!(reply_ok("OK - reboot to apply"));
        assert!(!reply_ok("Error, invalid radio params"));
        assert!(!reply_ok("ERROR: af must be 0-9"));
        assert!(!reply_ok("Unknown command"));
    }

    #[test]
    fn compares_values_by_meaning() {
        assert!(same_value("915.000,250.000,10,5", "915,250,10,5"));
        assert!(same_value("910.525,62.5,7,5", "910.525,62.500,7,5"));
        assert!(!same_value("915,250,10,5", "915,250,11,5"));
        assert!(same_value("ON", "on"));
        assert!(!same_value("Base", "base camp"));
    }

    #[test]
    fn plans_only_differences_and_hides_secrets() {
        let mut st = McState::default();
        st.settings.insert("name".into(), "Old".into());
        st.settings.insert("radio".into(), "915.000,250.000,10,5".into());
        st.settings.insert("guest.password".into(), "x".into());
        let mut p = McPlan::default();
        p.settings.insert("name".into(), "New".into());
        p.settings.insert("radio".into(), "915,250,10,5".into());
        p.settings.insert("guest.password".into(), "y".into());
        let c = plan_changes(&st, &p);
        assert_eq!(c.len(), 2);
        assert_eq!(c[0].path, "guest.password");
        assert_eq!(c[0].to, "<hidden>");
        assert_eq!(c[1].to, "New");
    }

    #[test]
    fn refuses_bad_plans() {
        let mut p = McPlan::default();
        p.settings.insert("public.key".into(), "00".into());
        assert!(check_plan(&p, false).is_err());
        let mut p = McPlan::default();
        p.settings.insert("name".into(), "a\rset prv.key 00".into());
        assert!(check_plan(&p, false).is_err());
        let p = McPlan { channels: vec![McChannel { index: 1, name: "Team".into(), secret: b64(&[1; 32]) }], ..Default::default() };
        assert!(check_plan(&p, true).is_err());
        let p = McPlan { ble_pin: Some(1234), ..Default::default() };
        assert!(check_plan(&p, true).is_err());
        let p = McPlan { channels: vec![McChannel { index: 1, name: "Team".into(), secret: b64(&[1; 16]) }], ..Default::default() };
        assert!(check_plan(&p, true).is_ok());
        assert!(check_plan(&p, false).is_err());
    }

    /// A pretend repeater on a TCP socket that behaves like the firmware's
    /// serial command line: echoes what it's sent, answers `  -> reply`.
    fn fake_repeater() -> (std::net::SocketAddr, std::sync::Arc<std::sync::Mutex<BTreeMap<String, String>>>) {
        use std::io::{Read, Write};
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = l.local_addr().unwrap();
        let prefs: BTreeMap<String, String> = [
            ("name", "Ridge Rptr"),
            ("radio", "910.525,62.500,7,5"),
            ("tx", "22"),
            ("advert.interval", "120"),
            ("guest.password", "guest"),
            ("role", "repeater"),
            ("public.key", "ABCDEF0123456789"),
        ]
        .into_iter()
        .map(|(a, b)| (a.to_string(), b.to_string()))
        .collect();
        let shared = std::sync::Arc::new(std::sync::Mutex::new(prefs));
        let p = shared.clone();
        std::thread::spawn(move || {
            let (mut c, _) = l.accept().unwrap();
            let mut line = Vec::new();
            let mut b = [0u8; 256];
            loop {
                let Ok(n) = c.read(&mut b) else { return };
                if n == 0 {
                    return;
                }
                for &ch in &b[..n] {
                    if ch == b'\n' {
                        continue;
                    }
                    let _ = c.write_all(&[ch]);
                    if ch != b'\r' {
                        line.push(ch);
                        continue;
                    }
                    let cmd = String::from_utf8_lossy(&line).to_string();
                    line.clear();
                    let mut prefs = p.lock().unwrap();
                    let reply = if cmd == "ver" {
                        "v1.18.0-81dbae5 (Build: 15-Oct-2026)".to_string()
                    } else if cmd == "board" {
                        "Heltec V3".to_string()
                    } else if let Some(k) = cmd.strip_prefix("get ") {
                        prefs.get(k).map(|v| format!("> {v}")).unwrap_or_else(|| "??: get".into())
                    } else if let Some(rest) = cmd.strip_prefix("set ") {
                        let (k, v) = rest.split_once(' ').unwrap_or((rest, ""));
                        if k == "tx" && v.parse::<i32>().unwrap_or(99) > 22 {
                            "Error, max 22".into()
                        } else {
                            prefs.insert(k.into(), v.into());
                            "OK".into()
                        }
                    } else if cmd.starts_with("password ") {
                        "password now: ****".into()
                    } else if cmd.is_empty() {
                        String::new()
                    } else {
                        "Unknown command".into()
                    };
                    let _ = c.write_all(b"\n");
                    if !reply.is_empty() {
                        let _ = c.write_all(format!("  -> {reply}\r\n").as_bytes());
                    }
                }
            }
        });
        (addr, shared)
    }

    #[test]
    fn reads_and_writes_a_command_line_repeater() {
        let (addr, prefs) = fake_repeater();
        let mut s = McSession::new(Target::Tcp { host: "127.0.0.1".into(), port: Some(addr.port()) });
        let log = |_: &str, _: &str| {};
        let st = s.read(&log).unwrap();
        assert_eq!(st.kind, "repeater");
        assert_eq!(st.firmware, "v1.18.0-81dbae5");
        assert_eq!(st.settings["name"], "Ridge Rptr");
        assert_eq!(st.node_id, "abcdef01");

        let mut plan = McPlan::default();
        plan.settings.insert("name".into(), "Ridge Two".into());
        plan.settings.insert("radio".into(), "910.525,62.5,7,5".into()); // same value, written differently
        plan.settings.insert("guest.password".into(), "newguest".into());
        plan.admin_password = Some("s3cret".into());
        let ch = s.changes(&plan).unwrap();
        assert_eq!(ch.len(), 3, "{ch:?}");
        let r = s.write(&plan, &log).unwrap();
        assert!(r.verified, "{:?}", r.mismatches);
        assert!(!r.restarted, "radio didn't change, so no restart");
        assert_eq!(prefs.lock().unwrap()["name"], "Ridge Two");
        assert_eq!(prefs.lock().unwrap()["guest.password"], "newguest");

        let mut bad = McPlan::default();
        bad.settings.insert("tx".into(), "30".into());
        let e = s.write(&bad, &log).unwrap_err().to_string();
        assert!(e.contains("refused tx"), "{e}");
    }
}
