//! Meshtastic radio sessions: read everything, write a reviewed plan, read back.

use std::collections::BTreeMap;
use std::time::{Duration, Instant};

use anyhow::{anyhow, bail, Context, Result};
use prost::Message;
use prost_reflect::{DynamicMessage, Value as PValue};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::link::{recognise, Chunk, Heard, Link, Target};
use crate::proto::{self, get_msg, get_u32, oneof_inner, rebuild, set_msg, to_json};

const PORT_ROUTING: i32 = 5;
const PORT_ADMIN: i32 = 6;
/// Config sections Forge never writes: the session key is per connection and
/// the on-screen UI settings belong to the radio's own menu.
const READ_ONLY_SECTIONS: &[&str] = &["sessionkey", "device_ui"];

pub type Log<'a> = &'a (dyn Fn(&str, &str) + Sync);

/// Everything read from one radio, as the UI sees it.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct RadioState {
    pub node_num: u32,
    pub node_id: String,
    pub target: Option<Target>,
    pub read_at: String,
    pub my_info: Value,
    pub metadata: Value,
    pub owner: Value,
    pub config: BTreeMap<String, Value>,
    pub module_config: BTreeMap<String, Value>,
    pub channels: Vec<Value>,
}

/// The original messages, kept so a write can carry over fields Forge doesn't know.
#[derive(Default, Clone)]
struct Raw {
    owner: Option<DynamicMessage>,
    config: BTreeMap<String, DynamicMessage>,
    module_config: BTreeMap<String, DynamicMessage>,
    channels: BTreeMap<u32, DynamicMessage>,
}

/// What the user approved on the review screen.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct Plan {
    #[serde(default)]
    pub owner: Option<Value>,
    #[serde(default)]
    pub config: BTreeMap<String, Value>,
    #[serde(default)]
    pub module_config: BTreeMap<String, Value>,
    #[serde(default)]
    pub channels: Vec<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Change {
    pub path: String,
    pub from: Value,
    pub to: Value,
}

#[derive(Debug, Clone, Serialize)]
pub struct WriteResult {
    pub written: usize,
    pub acked: usize,
    pub verified: bool,
    pub mismatches: Vec<Change>,
    pub after: Option<RadioState>,
}

pub struct Session {
    pub target: Target,
    link: Option<Link>,
    pub state: Option<RadioState>,
    raw: Raw,
    /// True once the radio has sent at least one Meshtastic frame. Until then we
    /// don't know what's on the port, so we send it nothing more than the wake-up.
    spoke_meshtastic: bool,
}

/// How long a radio gets to send its first Meshtastic frame before we decide
/// it isn't one (a MeshCore radio, a board in update mode, or another device).
const FIRST_FRAME_WAIT: Duration = Duration::from_secs(13);
/// Over Bluetooth, repeat the config request this often until the radio answers.
const BLE_ASK_AGAIN: Duration = Duration::from_secs(3);

/// The message for a port that never answered like a Meshtastic radio.
/// How long Forge listens to a serial port, sending nothing, before it speaks.
const LISTEN_FIRST: Duration = Duration::from_millis(1200);

pub fn update_mode_msg(port: &str) -> String {
    format!(
        "{port} is a board in update mode (its bootloader is waiting for new firmware). \
         Use the Firmware tab to install firmware, or press the board's reset button to start it normally. \
         Forge sent it nothing."
    )
}

pub fn not_meshtastic_msg(port: &str, heard_text: bool) -> String {
    let what = if heard_text {
        "It's sending text, but not Meshtastic data."
    } else {
        "It didn't answer at all."
    };
    format!(
        "{port} doesn't look like a Meshtastic radio. {what} It may be a MeshCore radio \
         (switch to MeshCore at the top), a board in update mode, \
         or another USB device. Forge sent it nothing else and let go of the port."
    )
}

impl Session {
    pub fn new(target: Target) -> Self {
        Session { target, link: None, state: None, raw: Raw::default(), spoke_meshtastic: false }
    }

    fn link(&mut self) -> Result<&mut Link> {
        if self.link.is_none() {
            self.link = Some(Link::open(&self.target)?);
        }
        Ok(self.link.as_mut().unwrap())
    }

    pub fn close(&mut self) {
        if let Some(mut l) = self.link.take() {
            if !self.spoke_meshtastic {
                return; // never a Meshtastic radio: just let go of the port
            }
            let mut bye = proto::new("ToRadio");
            bye.set_field_by_name("disconnect", PValue::Bool(true));
            let _ = l.send(&bye.encode_to_vec());
        }
    }

    /// Read every setting. Takes a few seconds; longer on radios with big node lists.
    pub fn read(&mut self, log: Log) -> Result<RadioState> {
        let nonce: u32 = rand::random::<u32>() % 1_000_000 + 1_000;
        let mut want = proto::new("ToRadio");
        want.set_field_by_name("want_config_id", PValue::U32(nonce));
        let begun = Instant::now();
        let target = self.target.clone();
        let label = target.label();
        let mut heard_text = false;
        // Borrow the link field directly so the spoke flag can be set while it's in use.
        if self.link.is_none() {
            // Listen first, sending nothing, so a board in update mode or a
            // MeshCore device is never sent Meshtastic bytes.
            let mut l = Link::open_passive(&self.target)?;
            if matches!(self.target, Target::Serial { .. }) {
                let heard = l.listen(LISTEN_FIRST)?;
                for t in &heard {
                    log("radio", t);
                }
                heard_text = !heard.is_empty();
                match recognise(&heard) {
                    Some(Heard::EspBootloader) => bail!(update_mode_msg(&label)),
                    Some(Heard::MeshCore) => bail!(not_meshtastic_msg(&label, true)),
                    None => {}
                }
            }
            l.wake()?;
            self.link = Some(l);
        }
        let link = self.link.as_mut().unwrap();
        link.send(&want.encode_to_vec())?;
        // Time the answer from when the request went out: finding a Bluetooth
        // radio and pairing it (typing the PIN) can take longer than the wait.
        let started = Instant::now();

        let mut st = RadioState { target: Some(target), ..Default::default() };
        let mut raw = Raw::default();
        let mut nodes: BTreeMap<u32, DynamicMessage> = BTreeMap::new();
        let deadline = started + Duration::from_secs(45);
        let ble = matches!(self.target, Target::Ble { .. });
        let mut asked = 1u32;
        loop {
            // Right after a Bluetooth connection (especially a fresh pairing) the
            // radio sometimes misses the first requests; keep asking every few seconds.
            if ble && !self.spoke_meshtastic && started.elapsed() > BLE_ASK_AGAIN * asked {
                asked += 1;
                log("read", "No answer yet over Bluetooth; asking again");
                link.send(&want.encode_to_vec())?;
            }
            if !self.spoke_meshtastic && started.elapsed() > FIRST_FRAME_WAIT {
                if ble {
                    bail!("{label} connected over Bluetooth but didn't send its settings. Try Read again; if it keeps happening, turn the radio off and on.");
                }
                bail!(not_meshtastic_msg(&label, heard_text));
            }
            if Instant::now() > deadline {
                bail!("The radio started sending its settings but didn't finish. Check the cable and try Read again.");
            }
            let Some(chunk) = link.next(Duration::from_millis(500))? else { continue };
            let bytes = match chunk {
                Chunk::Text(t) => {
                    heard_text = true;
                    log("radio", &t);
                    continue;
                }
                Chunk::Frame(f) => f,
            };
            let Ok(fr) = proto::decode("FromRadio", &bytes) else { continue };
            if which(&fr).is_some() || get_u32(&fr, "config_complete_id").is_some() {
                self.spoke_meshtastic = true;
            }
            let Some((field, inner)) = which(&fr) else {
                if get_u32(&fr, "config_complete_id") == Some(nonce) {
                    break;
                }
                continue;
            };
            match field.as_str() {
                "my_info" => {
                    st.node_num = get_u32(&inner, "my_node_num").unwrap_or(0);
                    st.my_info = to_json(&inner);
                }
                "metadata" => st.metadata = to_json(&inner),
                "node_info" => {
                    if let Some(n) = get_u32(&inner, "num") {
                        nodes.insert(n, inner);
                    }
                }
                "config" => {
                    if let Some((name, sec)) = oneof_inner(&inner) {
                        st.config.insert(name.clone(), to_json(&sec));
                        raw.config.insert(name, sec);
                    }
                }
                "moduleConfig" => {
                    if let Some((name, sec)) = oneof_inner(&inner) {
                        st.module_config.insert(name.clone(), to_json(&sec));
                        raw.module_config.insert(name, sec);
                    }
                }
                "channel" => {
                    let idx = get_u32(&inner, "index").unwrap_or(0);
                    raw.channels.insert(idx, inner);
                }
                _ => {}
            }
        }
        if st.node_num == 0 {
            bail!("The radio didn't say who it is. Is it running Meshtastic firmware?");
        }
        st.node_id = format!("!{:08x}", st.node_num);
        if let Some(me) = nodes.get(&st.node_num).and_then(|n| get_msg(n, "user")) {
            st.owner = to_json(&me);
            raw.owner = Some(me);
        }
        st.channels = raw.channels.values().map(to_json).collect();
        // A read that ended early can look complete. Say what's missing, so a
        // write never fills a gap with blanks.
        let mut gaps: Vec<String> = Vec::new();
        if raw.owner.is_none() {
            gaps.push("owner (name and keys)".into());
        }
        for s in ["device", "lora"] {
            if !raw.config.contains_key(s) {
                gaps.push(format!("{s} settings"));
            }
        }
        if !raw.channels.is_empty() && raw.channels.len() < 8 {
            gaps.push(format!("channels ({} of 8 slots)", raw.channels.len()));
        }
        if !gaps.is_empty() {
            log("warn", &format!("The radio didn't send everything: {}. Those parts can't be changed until a fuller read; press Read again.", gaps.join(", ")));
        }
        st.read_at = chrono::Local::now().to_rfc3339();
        log(
            "read",
            &format!(
                "{} settings sections, {} channel slots, owner — {:.1} s",
                st.config.len() + st.module_config.len(),
                st.channels.len(),
                begun.elapsed().as_secs_f32()
            ),
        );
        self.state = Some(st.clone());
        self.raw = raw;
        Ok(st)
    }

    /// Every field the plan changes, compared with the last read.
    pub fn changes(&self, plan: &Plan) -> Result<Vec<Change>> {
        let st = self.state.as_ref().ok_or_else(|| anyhow!("Read the radio first"))?;
        Ok(plan_changes(st, plan))
    }

    /// Write the plan in one edit transaction, then read the radio back and compare.
    pub fn write(&mut self, plan: &Plan, log: Log) -> Result<WriteResult> {
        let before = self.state.clone().ok_or_else(|| anyhow!("Read the radio first"))?;
        let changes = plan_changes(&before, plan);
        if changes.is_empty() {
            bail!("Nothing to write: the plan matches the radio");
        }
        let my = before.node_num;
        let raw = self.raw.clone();
        let mut msgs: Vec<(String, &str, PValue)> = Vec::new();

        if let Some(owner) = &plan.owner {
            if Some(owner) != Some(&before.owner) {
                // Without the radio's own owner record, a write would drop fields such
                // as its public key. Refuse rather than guess.
                let orig = raw.owner.clone().ok_or_else(|| {
                    anyhow!("The radio didn't send its owner details (name and keys) in the last read, so they can't be changed safely. Press Read again, then try once more.")
                })?;
                msgs.push(("owner".into(), "set_owner", PValue::Message(rebuild(&orig, owner)?)));
            }
        }
        for ch in &plan.channels {
            let idx = ch.get("index").and_then(Value::as_u64).unwrap_or(0) as u32;
            let orig = raw.channels.get(&idx).cloned().unwrap_or_else(|| proto::new("Channel"));
            if before.channels.get(idx as usize) != Some(ch) {
                msgs.push((format!("channel {idx}"), "set_channel", PValue::Message(rebuild(&orig, ch)?)));
            }
        }
        for (name, v) in &plan.config {
            if READ_ONLY_SECTIONS.contains(&name.as_str()) || before.config.get(name) == Some(v) {
                continue;
            }
            let orig = raw.config.get(name).cloned().ok_or_else(|| anyhow!("The radio has no {name} settings"))?;
            let mut wrap = proto::new("Config");
            set_msg(&mut wrap, name, rebuild(&orig, v)?)?;
            msgs.push((format!("config {name}"), "set_config", PValue::Message(wrap)));
        }
        for (name, v) in &plan.module_config {
            if before.module_config.get(name) == Some(v) {
                continue;
            }
            let orig = raw.module_config.get(name).cloned().ok_or_else(|| anyhow!("The radio has no {name} module"))?;
            let mut wrap = proto::new("ModuleConfig");
            set_msg(&mut wrap, name, rebuild(&orig, v)?)?;
            msgs.push((format!("module {name}"), "set_module_config", PValue::Message(wrap)));
        }

        log("write", &format!("Begin edit · {} change(s) in {} message(s)", changes.len(), msgs.len()));
        let mut acked = 0;
        if self.admin(my, "begin_edit_settings", PValue::Bool(true), log)? {
            acked += 1;
        }
        // Once settings start going in, the radio may restart to apply them and
        // drop the connection (Bluetooth especially). That's expected: stop
        // sending and let the read-back reconnect and check what actually stuck.
        let mut dropped = false;
        for (label, field, value) in msgs.iter() {
            match self.admin(my, field, value.clone(), log) {
                Ok(a) => acked += a as usize,
                Err(e) => {
                    log("warn", &format!("Connection dropped after {label} ({e:#}); the radio is probably restarting"));
                    dropped = true;
                    break;
                }
            }
            log("write", &format!("Sent {label}"));
        }
        if !dropped {
            match self.admin(my, "commit_edit_settings", PValue::Bool(true), log) {
                Ok(a) => acked += a as usize,
                Err(e) => log("warn", &format!("Connection dropped while committing ({e:#}); the radio is probably restarting")),
            }
            log("write", "Committed. The radio may restart to apply the changes.");
        }

        // Read back. The radio often restarts, so reconnect until it answers.
        self.close();
        std::thread::sleep(Duration::from_millis(1500));
        let after = self.read_back(log)?;
        let mismatches = verify(plan, &after);
        let verified = mismatches.is_empty();
        log(
            if verified { "verify" } else { "warn" },
            &if verified {
                format!("Read back {} of {} changes — matches", changes.len(), changes.len())
            } else {
                format!("{} change(s) didn't stick", mismatches.len())
            },
        );
        Ok(WriteResult { written: msgs.len(), acked, verified, mismatches, after: Some(after) })
    }

    /// Ask an nRF52 or RP2040 radio to restart into its UF2 bootloader, so new
    /// firmware can be copied to it like a USB drive. The radio usually drops the
    /// connection before it can acknowledge, so a missing ack isn't an error.
    pub fn enter_update_mode(&mut self, log: Log) -> Result<()> {
        let my = self.state.as_ref().map(|s| s.node_num).ok_or_else(|| anyhow!("Read the radio first"))?;
        log("firmware", "Asking the radio to restart into update mode");
        if let Err(e) = self.admin(my, "enter_dfu_mode_request", PValue::Bool(true), log) {
            log("firmware", &format!("Connection closed ({e:#}); the radio is probably restarting"));
        }
        // Let go of the port without the usual goodbye: the radio is restarting.
        self.link = None;
        Ok(())
    }

    fn read_back(&mut self, log: Log) -> Result<RadioState> {
        let until = Instant::now() + Duration::from_secs(90);
        let mut last = None;
        while Instant::now() < until {
            match self.read(log) {
                Ok(st) => return Ok(st),
                Err(e) => {
                    self.link = None;
                    last = Some(e);
                    std::thread::sleep(Duration::from_secs(2));
                }
            }
        }
        Err(last.unwrap_or_else(|| anyhow!("timed out")).context("The radio didn't come back after the write"))
    }

    /// Send one admin message to the radio itself and wait briefly for its ack.
    fn admin(&mut self, to: u32, field: &str, value: PValue, log: Log) -> Result<bool> {
        let mut admin = proto::new("AdminMessage");
        admin.try_set_field_by_name(field, value).map_err(|e| anyhow!("admin {field}: {e}"))?;
        let id: u32 = rand::random::<u32>() | 1;
        let mut data = proto::new("Data");
        data.set_field_by_name("portnum", PValue::EnumNumber(PORT_ADMIN));
        data.set_field_by_name("payload", PValue::Bytes(admin.encode_to_vec().into()));
        let mut pkt = proto::new("MeshPacket");
        pkt.set_field_by_name("to", PValue::U32(to));
        pkt.set_field_by_name("id", PValue::U32(id));
        pkt.set_field_by_name("want_ack", PValue::Bool(true));
        pkt.set_field_by_name("decoded", PValue::Message(data));
        let mut tr = proto::new("ToRadio");
        tr.set_field_by_name("packet", PValue::Message(pkt));

        let link = self.link()?;
        link.send(&tr.encode_to_vec())?;
        let until = Instant::now() + Duration::from_secs(4);
        while Instant::now() < until {
            match link.next(Duration::from_millis(250))? {
                Some(Chunk::Frame(f)) => {
                    let Ok(fr) = proto::decode("FromRadio", &f) else { continue };
                    if let Some(p) = get_msg(&fr, "packet") {
                        if let Some(d) = get_msg(&p, "decoded") {
                            if get_u32(&d, "portnum") == Some(PORT_ROUTING as u32) && get_u32(&d, "request_id") == Some(id) {
                                return Ok(true);
                            }
                        }
                    }
                }
                Some(Chunk::Text(t)) => log("radio", &t),
                None => {}
            }
        }
        log("warn", &format!("No acknowledgement for {field}; the read-back will tell"));
        Ok(false)
    }
}

/// The oneof field set in a FromRadio (my_info, config, channel...).
fn which(fr: &DynamicMessage) -> Option<(String, DynamicMessage)> {
    oneof_inner(fr)
}

pub fn plan_changes(st: &RadioState, plan: &Plan) -> Vec<Change> {
    let mut out = Vec::new();
    if let Some(o) = &plan.owner {
        diff_json("owner", &st.owner, o, &mut out);
    }
    for (k, v) in &plan.config {
        diff_json(&format!("config.{k}"), st.config.get(k).unwrap_or(&Value::Null), v, &mut out);
    }
    for (k, v) in &plan.module_config {
        diff_json(&format!("module_config.{k}"), st.module_config.get(k).unwrap_or(&Value::Null), v, &mut out);
    }
    for ch in &plan.channels {
        let idx = ch.get("index").and_then(Value::as_u64).unwrap_or(0) as usize;
        diff_json(&format!("channel[{idx}]"), st.channels.get(idx).unwrap_or(&Value::Null), ch, &mut out);
    }
    out
}

/// Fields the plan asked for that the radio doesn't report after the write.
pub fn verify(plan: &Plan, after: &RadioState) -> Vec<Change> {
    let mut wanted = Vec::new();
    // Compare only the fields the plan sets, so values the radio fills in
    // itself (keys it generates, read-only counters) don't count as failures.
    let chk = |prefix: &str, want: &Value, got: &Value, out: &mut Vec<Change>| {
        let mut d = Vec::new();
        diff_json(prefix, got, want, &mut d);
        out.extend(d.into_iter().map(|c| Change { path: c.path, from: c.from, to: c.to }));
    };
    if let Some(o) = &plan.owner {
        chk("owner", &strip_volatile(o), &strip_volatile(&after.owner), &mut wanted);
    }
    for (k, v) in &plan.config {
        if READ_ONLY_SECTIONS.contains(&k.as_str()) {
            continue;
        }
        chk(&format!("config.{k}"), v, after.config.get(k).unwrap_or(&Value::Null), &mut wanted);
    }
    for (k, v) in &plan.module_config {
        chk(&format!("module_config.{k}"), v, after.module_config.get(k).unwrap_or(&Value::Null), &mut wanted);
    }
    for ch in &plan.channels {
        let idx = ch.get("index").and_then(Value::as_u64).unwrap_or(0) as usize;
        chk(&format!("channel[{idx}]"), ch, after.channels.get(idx).unwrap_or(&Value::Null), &mut wanted);
    }
    wanted
}

fn strip_volatile(v: &Value) -> Value {
    let mut v = v.clone();
    if let Some(o) = v.as_object_mut() {
        o.remove("public_key");
    }
    v
}

pub fn diff_json(path: &str, a: &Value, b: &Value, out: &mut Vec<Change>) {
    match (a, b) {
        (Value::Object(x), Value::Object(y)) => {
            let mut keys: Vec<&String> = x.keys().chain(y.keys()).collect();
            keys.sort();
            keys.dedup();
            for k in keys {
                diff_json(&format!("{path}.{k}"), x.get(k).unwrap_or(&Value::Null), y.get(k).unwrap_or(&Value::Null), out);
            }
        }
        _ if a == b => {}
        // A missing field and its default mean the same thing in proto3.
        (Value::Null, v) | (v, Value::Null) if is_default(v) => {}
        _ => out.push(Change { path: path.to_string(), from: a.clone(), to: b.clone() }),
    }
}

fn is_default(v: &Value) -> bool {
    match v {
        Value::Bool(b) => !b,
        Value::Number(n) => n.as_f64() == Some(0.0),
        Value::String(s) => s.is_empty() || s == "0",
        Value::Array(a) => a.is_empty(),
        Value::Object(o) => o.values().all(is_default),
        Value::Null => true,
    }
}

/// The settings a fresh copy of the plan would contain if it changed nothing.
pub fn empty_plan_for(st: &RadioState) -> Value {
    json!({ "owner": st.owner, "config": st.config, "module_config": st.module_config, "channels": st.channels })
}

pub fn ensure_meshtastic(st: &RadioState) -> Result<()> {
    if st.config.is_empty() {
        return Err(anyhow!("No settings came back")).context("Is this a Meshtastic radio?");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn state() -> RadioState {
        let mut st = RadioState::default();
        st.config.insert("lora".into(), json!({"hop_limit": 7, "tx_power": 30, "region": "US"}));
        st.channels = vec![json!({"index": 0, "role": "PRIMARY", "settings": {"name": "Home", "psk": "AQ=="}})];
        st.owner = json!({"long_name": "Base Camp 1", "short_name": "BC1", "public_key": "abc"});
        st
    }

    #[test]
    fn changes_list_only_edited_fields() {
        let st = state();
        let mut plan = Plan::default();
        plan.config.insert("lora".into(), json!({"hop_limit": 3, "tx_power": 30, "region": "US"}));
        plan.channels.push(json!({"index": 0, "role": "PRIMARY", "settings": {"name": "Ops", "psk": "AQ=="}}));
        let c = plan_changes(&st, &plan);
        assert_eq!(c.len(), 2);
        assert_eq!(c[0].path, "config.lora.hop_limit");
        assert_eq!(c[0].from, json!(7));
        assert_eq!(c[1].path, "channel[0].settings.name");
    }

    #[test]
    fn verify_ignores_fields_the_radio_fills_in() {
        let mut plan = Plan::default();
        plan.owner = Some(json!({"long_name": "Tech1", "short_name": "T1", "public_key": "abc"}));
        let mut after = state();
        after.owner = json!({"long_name": "Tech1", "short_name": "T1", "public_key": "zzz"});
        assert!(verify(&plan, &after).is_empty());
        after.owner["short_name"] = json!("BC1");
        assert_eq!(verify(&plan, &after).len(), 1);
    }

    #[test]
    fn missing_and_default_are_equal() {
        let mut out = Vec::new();
        diff_json("x", &json!({"a": 0, "b": false}), &json!({}), &mut out);
        assert!(out.is_empty());
    }

    /// A device that only prints text (like a radio running other firmware) is
    /// turned away after the first-frame wait, with a message that says so.
    #[test]
    fn a_device_that_never_speaks_meshtastic_is_named_as_such() {
        use std::io::Write as _;
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        std::thread::spawn(move || {
            let (mut c, _) = l.accept().unwrap();
            for _ in 0..60 {
                if c.write_all(b"hello from some other firmware\r\n").is_err() {
                    break;
                }
                std::thread::sleep(Duration::from_millis(250));
            }
        });
        let mut s = Session::new(Target::Tcp { host: "127.0.0.1".into(), port: Some(port) });
        let t = Instant::now();
        let err = s.read(&|_, _| {}).unwrap_err().to_string();
        assert!(err.contains("doesn't look like a Meshtastic radio"), "{err}");
        assert!(err.contains("sending text"), "{err}");
        assert!(t.elapsed() < Duration::from_secs(20));
        assert!(!s.spoke_meshtastic);
    }
}
