//! Bluetooth LE links for Meshtastic and MeshCore radios.
//!
//! The rest of Forge talks to a byte stream (serial or TCP). A Bluetooth radio
//! instead exchanges whole packets, so `BleWire` translates both ways:
//!  * Meshtastic: framed `0x94 0xC3 len` packets written by Forge go to the
//!    ToRadio characteristic; packets read from FromRadio come back framed.
//!  * MeshCore companion (Nordic UART service): `<` frames go to RX, and
//!    notifications from TX come back as `>` frames.
//!
//! Pairing (a PIN) is handled by the operating system's own Bluetooth prompt.

use std::collections::VecDeque;
use std::io::{Read, Write};
use std::pin::Pin;
use std::time::{Duration, Instant};

use anyhow::{anyhow, bail, Context, Result};
use btleplug::api::{Central, CharPropFlags, Characteristic, Manager as _, Peripheral as _, ScanFilter, ValueNotification, WriteType};
use btleplug::platform::{Manager, Peripheral};
use futures::{Stream, StreamExt};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

pub const MT_SERVICE: Uuid = Uuid::from_u128(0x6ba1b218_15a8_461f_9fa8_5dcae273eafd);
const MT_TO_RADIO: Uuid = Uuid::from_u128(0xf75c76d2_129e_4dad_a1dd_7866124401e7);
const MT_FROM_RADIO: Uuid = Uuid::from_u128(0x2c55e69e_4993_11ed_b878_0242ac120002);
const MT_FROM_NUM: Uuid = Uuid::from_u128(0xed9da18b_a800_4f66_a670_aa7547e34453);
pub const NUS_SERVICE: Uuid = Uuid::from_u128(0x6e400001_b5a3_f393_e0a9_e50e24dcca9e);
const NUS_RX: Uuid = Uuid::from_u128(0x6e400002_b5a3_f393_e0a9_e50e24dcca9e);
const NUS_TX: Uuid = Uuid::from_u128(0x6e400003_b5a3_f393_e0a9_e50e24dcca9e);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct BleRadio {
    pub id: String,
    pub name: String,
    pub rssi: Option<i16>,
    /// "meshtastic" or "meshcore".
    pub system: String,
}

fn runtime() -> Result<tokio::runtime::Runtime> {
    tokio::runtime::Builder::new_current_thread().enable_all().build().context("Bluetooth runtime")
}

async fn adapter() -> Result<btleplug::platform::Adapter> {
    let m = Manager::new().await.map_err(|e| anyhow!("Bluetooth isn't available: {e}"))?;
    m.adapters().await?.into_iter().next().ok_or_else(|| anyhow!("This computer has no Bluetooth adapter, or Bluetooth is off."))
}

/// Turn the operating system's Bluetooth errors into what to do next.
pub fn connect_help(e: &str) -> String {
    let l = e.to_ascii_lowercase();
    if l.contains("removed pairing") || l.contains("pairing information") || l.contains("authentication") {
        "This computer still has an old Bluetooth pairing for this radio, but the radio has forgotten it \
         (it was reset or reflashed). Open your computer's Bluetooth settings, remove (forget) the radio, \
         then connect again and enter its PIN. It may be listed under the name it had before it was reflashed."
            .into()
    } else {
        format!("Couldn't connect over Bluetooth: {e}. If the radio is connected to a phone, disconnect it there first.")
    }
}

fn system_of(services: &[Uuid]) -> Option<&'static str> {
    if services.contains(&MT_SERVICE) {
        Some("meshtastic")
    } else if services.contains(&NUS_SERVICE) {
        Some("meshcore")
    } else {
        None
    }
}

/// Look for Meshtastic and MeshCore radios nearby for `secs` seconds.
pub fn scan(secs: u64) -> Result<Vec<BleRadio>> {
    runtime()?.block_on(async {
        let a = adapter().await?;
        a.start_scan(ScanFilter { services: vec![MT_SERVICE, NUS_SERVICE] }).await?;
        tokio::time::sleep(Duration::from_secs(secs)).await;
        let _ = a.stop_scan().await;
        let mut out = Vec::new();
        for p in a.peripherals().await? {
            let Some(props) = p.properties().await? else { continue };
            let Some(system) = system_of(&props.services) else { continue };
            out.push(BleRadio {
                id: p.id().to_string(),
                name: props.local_name.or(props.advertisement_name).unwrap_or_else(|| "Unnamed radio".into()),
                rssi: props.rssi,
                system: system.into(),
            });
        }
        out.sort_by(|a, b| b.rssi.cmp(&a.rssi));
        Ok(out)
    })
}

/// Diagnostics: every Bluetooth device heard, radio or not (name, services).
pub fn scan_all(secs: u64) -> Result<Vec<(String, Vec<Uuid>, Option<i16>)>> {
    runtime()?.block_on(async {
        let a = adapter().await?;
        a.start_scan(ScanFilter::default()).await?;
        tokio::time::sleep(Duration::from_secs(secs)).await;
        let _ = a.stop_scan().await;
        let mut out = Vec::new();
        for p in a.peripherals().await? {
            if let Some(props) = p.properties().await? {
                out.push((props.local_name.unwrap_or_default(), props.services, props.rssi));
            }
        }
        Ok(out)
    })
}

type Notes = Pin<Box<dyn Stream<Item = ValueNotification> + Send>>;

static T0: std::sync::OnceLock<Instant> = std::sync::OnceLock::new();

/// Diagnostics when FORGE_BLE_DEBUG is set: elapsed seconds + message.
fn dbg(msg: impl AsRef<str>) {
    if std::env::var_os("FORGE_BLE_DEBUG").is_some() {
        let t = T0.get_or_init(Instant::now).elapsed().as_secs_f32();
        eprintln!("[ble {t:6.2}] {}", msg.as_ref());
    }
}

/// How long to wait for someone to type the PIN.
const PAIRING_WAIT: Duration = Duration::from_secs(120);
/// Where macOS shows its Bluetooth PIN request; easy to miss.
const MAC_HINT: &str = "On a Mac the request appears as a notification in the top-right corner: click it to type the PIN, within about 30 seconds.";
/// The radio gave up waiting for the PIN and the link is gone for good.
const GAVE_UP: &str = "The radio stopped waiting for its PIN and closed the Bluetooth connection. Connect again and enter the PIN when your computer asks (123456 unless you changed it, or the number on the radio's screen). On a Mac the request appears as a notification in the top-right corner: click it to type the PIN, within about 30 seconds.";
/// Wait this long after the prompt appears before asking again.
const FIRST_RETRY: Duration = Duration::from_secs(20);
const RETRY_EVERY: Duration = Duration::from_secs(10);

/// A request that needs an encrypted (paired) link.
/// ToRadio { heartbeat: {} } (field 7, empty message).
const HEARTBEAT: [u8; 2] = [0x3a, 0x00];
/// MeshCore's device query (command 22, app protocol 3). The radio only answers
/// with its model and firmware version, and Forge skips replies it didn't ask for.
const MC_DEVICE_QUERY: [u8; 2] = [22, 3];

enum Probe {
    Read(Characteristic),
    Write(Characteristic, Vec<u8>),
    Subscribe(Characteristic),
}

fn needs_pairing(e: &str) -> bool {
    let m = e.to_ascii_lowercase();
    m.contains("insufficient") || m.contains("authentication") || m.contains("encryption") || m.contains("pairing")
}

/// Run `probe`; if the radio says the link must be paired first, wait for the
/// PIN to be entered (reconnecting if the radio restarts the link) and try again.
async fn secure(p: &Peripheral, probe: Probe) -> Result<()> {
    let attempt = || async {
        match &probe {
            Probe::Read(c) => p.read(c).await.map(|_| ()),
            Probe::Write(c, v) => p.write(c, v, WriteType::WithResponse).await,
            Probe::Subscribe(c) => p.subscribe(c).await,
        }
    };
    let what = match &probe {
        Probe::Read(_) => "read probe",
        Probe::Write(..) => "pairing probe",
        Probe::Subscribe(_) => "subscribe",
    };
    let first = match attempt().await {
        Ok(()) => {
            dbg(format!("{what}: ok"));
            return Ok(());
        }
        Err(e) => e.to_string(),
    };
    dbg(format!("{what}: {first}"));
    if !needs_pairing(&first) {
        bail!("Bluetooth request failed: {first}");
    }
    eprintln!("[bluetooth] The radio needs pairing. Enter its PIN in your computer's prompt (123456 unless it was changed, or the number on the radio's screen). {}", MAC_HINT);
    let start = Instant::now();
    let mut next_try = start + FIRST_RETRY;
    let mut last = first;
    let mut dropped = false;
    let mut gone = 0;
    while start.elapsed() < PAIRING_WAIT {
        tokio::time::sleep(Duration::from_millis(500)).await;
        if !p.is_connected().await.unwrap_or(false) {
            // Some radios drop the link once bonding finishes; the next connection is encrypted.
            if !dropped {
                eprintln!("[bluetooth] The radio restarted the connection; reconnecting.");
                dropped = true;
            }
            match p.connect().await {
                Ok(()) => match p.discover_services().await {
                    Ok(()) => {
                        dbg("reconnected");
                        dropped = false;
                        gone = 0;
                        next_try = Instant::now();
                    }
                    Err(e) => {
                        dbg(format!("reconnect discovery: {e}"));
                        tokio::time::sleep(Duration::from_secs(2)).await;
                        continue;
                    }
                },
                Err(e) => {
                    dbg(format!("reconnect: {e}"));
                    // macOS forgets a radio that dropped the link before pairing finished;
                    // retrying the same handle can never work, so stop and say why.
                    if e.to_string().to_ascii_lowercase().contains("no longer available") {
                        gone += 1;
                        if gone >= 3 {
                            bail!(GAVE_UP);
                        }
                    }
                    tokio::time::sleep(Duration::from_secs(2)).await;
                    continue;
                }
            }
        }
        if Instant::now() < next_try {
            continue;
        }
        match attempt().await {
            Ok(()) => {
                eprintln!("[bluetooth] Paired after {:.0} s.", start.elapsed().as_secs_f32());
                return Ok(());
            }
            Err(e) => {
                last = e.to_string();
                if !needs_pairing(&last) && !last.to_ascii_lowercase().contains("no longer available") {
                    bail!("Bluetooth request failed: {last}");
                }
            }
        }
        next_try = Instant::now() + RETRY_EVERY;
    }
    bail!(
        "Bluetooth pairing didn't finish within {} s ({last}). Enter the radio's PIN when your computer asks \
         (123456 unless you changed it, or the number on the radio's screen), then try again. {MAC_HINT}",
        PAIRING_WAIT.as_secs()
    )
}

pub struct BleWire {
    rt: tokio::runtime::Runtime,
    p: Peripheral,
    meshtastic: bool,
    to: Characteristic,
    from: Characteristic,
    notes: Notes,
    out: VecDeque<u8>,
    pending: Vec<u8>,
    wait: Duration,
}

impl BleWire {
    pub fn open(id: &str) -> Result<BleWire> {
        let rt = runtime()?;
        let (p, meshtastic, to, from, notes) = rt.block_on(async {
            let a = adapter().await?;
            a.start_scan(ScanFilter { services: vec![MT_SERVICE, NUS_SERVICE] }).await?;
            let until = Instant::now() + Duration::from_secs(10);
            let p = loop {
                if let Some(p) = a.peripherals().await?.into_iter().find(|p| p.id().to_string() == id) {
                    break p;
                }
                if Instant::now() > until {
                    let _ = a.stop_scan().await;
                    bail!("Couldn't find that Bluetooth radio. Is it on, nearby, and not connected to a phone?");
                }
                tokio::time::sleep(Duration::from_millis(300)).await;
            };
            let _ = a.stop_scan().await;
            dbg("connecting");
            p.connect().await.map_err(|e| { dbg(format!("connect raw: {e:?}")); anyhow!(connect_help(&e.to_string())) })?;
            dbg("connected");
            p.discover_services().await?;
            let chars = p.characteristics();
            let find = |u: Uuid| chars.iter().find(|c| c.uuid == u).cloned();
            let (meshtastic, to, from, notify) = if let (Some(t), Some(f)) = (find(MT_TO_RADIO), find(MT_FROM_RADIO)) {
                (true, t, f, find(MT_FROM_NUM))
            } else if let (Some(rx), Some(tx)) = (find(NUS_RX), find(NUS_TX)) {
                (false, rx, tx.clone(), Some(tx))
            } else {
                let _ = p.disconnect().await;
                bail!("That Bluetooth device isn't a Meshtastic or MeshCore radio.");
            };
            // Make sure the link is paired before doing anything else. The first
            // protected request makes the computer show its PIN prompt; after that
            // Forge waits quietly, because repeating requests while the prompt is
            // open can make the radio abort pairing and drop the link.
            if meshtastic {
                // ToRadio is the protected characteristic (FromRadio can be readable
                // unpaired). A heartbeat only keeps the connection alive, so it is
                // a harmless way to make the computer pair before the real requests.
                secure(&p, Probe::Write(to.clone(), HEARTBEAT.to_vec())).await?;
                // Reads can be refused separately until encryption is up; check them too.
                // FromRadio is empty until Forge asks for the config, so this has no side effects.
                secure(&p, Probe::Read(from.clone())).await?;
            } else {
                // MeshCore protects the RX characteristic. Probe it before subscribing,
                // so the radio's reply to the probe isn't delivered, and so a link the
                // radio restarts after bonding is reconnected before the real requests.
                secure(&p, Probe::Write(to.clone(), MC_DEVICE_QUERY.to_vec())).await?;
            }
            let notes = p.notifications().await?;
            if let Some(n) = notify {
                if n.properties.contains(CharPropFlags::NOTIFY) || n.properties.contains(CharPropFlags::INDICATE) {
                    secure(&p, Probe::Subscribe(n)).await?;
                }
            }
            Ok::<_, anyhow::Error>((p, meshtastic, to, from, notes))
        })?;
        Ok(BleWire { rt, p, meshtastic, to, from, notes, out: VecDeque::new(), pending: Vec::new(), wait: Duration::from_millis(200) })
    }

    /// Send every complete frame waiting in `pending` as one Bluetooth packet each.
    fn flush_frames(&mut self) -> Result<()> {
        loop {
            let (start, hdr) = if self.meshtastic {
                // 0x94 0xC3 len_hi len_lo; lone 0xC3 wake bytes are dropped.
                match self.pending.windows(2).position(|w| w == [0x94, 0xC3]) {
                    Some(i) => (i, 4),
                    None => {
                        let keep = if self.pending.last() == Some(&0x94) { 1 } else { 0 };
                        let n = self.pending.len() - keep;
                        self.pending.drain(..n);
                        return Ok(());
                    }
                }
            } else {
                match self.pending.iter().position(|&b| b == b'<') {
                    Some(i) => (i, 3),
                    None => {
                        self.pending.clear();
                        return Ok(());
                    }
                }
            };
            self.pending.drain(..start);
            if self.pending.len() < hdr {
                return Ok(());
            }
            let len = if self.meshtastic {
                (self.pending[2] as usize) << 8 | self.pending[3] as usize
            } else {
                self.pending[1] as usize | (self.pending[2] as usize) << 8
            };
            if self.pending.len() < hdr + len {
                return Ok(());
            }
            let payload: Vec<u8> = self.pending[hdr..hdr + len].to_vec();
            dbg(format!("write {} bytes", payload.len()));
            self.pending.drain(..hdr + len);
            let (p, c) = (&self.p, &self.to);
            // The first write to a PIN-protected radio is refused until pairing
            // finishes; the system shows its PIN prompt then. Wait for it.
            self.rt.block_on(async {
                let until = Instant::now() + Duration::from_secs(45);
                loop {
                    match p.write(c, &payload, WriteType::WithResponse).await {
                        Ok(()) => {
                            dbg("write ok");
                            return Ok(());
                        }
                        Err(e) => {
                            dbg(format!("write refused: {e}"));
                            let m = e.to_string().to_ascii_lowercase();
                            let pairing = m.contains("insufficient") || m.contains("authentication") || m.contains("encryption");
                            if !pairing || Instant::now() > until {
                                return Err(if pairing {
                                    anyhow!("Bluetooth pairing didn't finish. Enter the radio's PIN when your computer asks (123456 unless you changed it, or the number on the radio's screen), then try again.")
                                } else {
                                    anyhow!("Bluetooth write failed: {e}")
                                });
                            }
                            // Don't hammer the radio while the PIN prompt is open.
                            tokio::time::sleep(RETRY_EVERY).await;
                        }
                    }
                }
            })?;
        }
    }

    fn push_packet(&mut self, pkt: &[u8]) {
        if self.meshtastic {
            self.out.extend([0x94, 0xC3, (pkt.len() >> 8) as u8, (pkt.len() & 0xff) as u8]);
        } else {
            self.out.extend([b'>', (pkt.len() & 0xff) as u8, (pkt.len() >> 8) as u8]);
        }
        self.out.extend(pkt);
    }

    /// Fetch whatever the radio has for us, waiting up to `self.wait`.
    fn fill(&mut self) -> Result<()> {
        let wait = self.wait;
        if self.meshtastic {
            // FromRadio is read until it comes back empty.
            for _ in 0..64 {
                let (p, c) = (&self.p, &self.from);
                dbg("read FromRadio");
                let pkt = match self.rt.block_on(p.read(c)) {
                    Ok(pkt) => pkt,
                    Err(e) if needs_pairing(&e.to_string()) => {
                        // Encryption is still being set up; try again on the next poll.
                        dbg(format!("read refused: {e}"));
                        std::thread::sleep(Duration::from_millis(500));
                        break;
                    }
                    Err(e) => return Err(anyhow!("Bluetooth read failed: {e}")),
                };
                dbg(format!("read {} bytes", pkt.len()));
                if pkt.is_empty() {
                    break;
                }
                self.push_packet(&pkt);
            }
            if self.out.is_empty() {
                // Nothing yet: wait for a FromNum notification (or the timeout).
                let notes = &mut self.notes;
                let _ = self.rt.block_on(async { tokio::time::timeout(wait, notes.next()).await });
            }
        } else {
            let notes = &mut self.notes;
            let tx = self.from.uuid;
            let got = self.rt.block_on(async {
                let mut v = Vec::new();
                if let Ok(Some(n)) = tokio::time::timeout(wait, notes.next()).await {
                    if n.uuid == tx {
                        v.push(n.value);
                    }
                    // Collect anything else already queued.
                    while let Ok(Some(n)) = tokio::time::timeout(Duration::from_millis(5), notes.next()).await {
                        if n.uuid == tx {
                            v.push(n.value);
                        }
                    }
                }
                v
            });
            for pkt in got {
                self.push_packet(&pkt);
            }
        }
        Ok(())
    }
}

impl Read for BleWire {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if self.out.is_empty() {
            self.fill().map_err(std::io::Error::other)?;
        }
        if self.out.is_empty() {
            return Err(std::io::ErrorKind::TimedOut.into());
        }
        let n = buf.len().min(self.out.len());
        for (i, b) in self.out.drain(..n).enumerate() {
            buf[i] = b;
        }
        Ok(n)
    }
}

impl Write for BleWire {
    fn write(&mut self, b: &[u8]) -> std::io::Result<usize> {
        self.pending.extend_from_slice(b);
        self.flush_frames().map_err(std::io::Error::other)?;
        Ok(b.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        self.flush_frames().map_err(std::io::Error::other)
    }
}

impl BleWire {
    pub fn set_wait(&mut self, d: Duration) {
        self.wait = d;
    }
}

impl Drop for BleWire {
    fn drop(&mut self) {
        let p = &self.p;
        let _ = self.rt.block_on(p.disconnect());
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn explains_a_stale_pairing() {
        assert!(super::connect_help("Runtime Error: Peer removed pairing information").contains("forget"));
        assert!(super::connect_help("timeout").contains("phone"));
    }

    #[test]
    fn heartbeat_is_an_empty_toradio_heartbeat() {
        use prost::Message;
        let mut m = crate::proto::new("ToRadio");
        m.set_field_by_name("heartbeat", prost_reflect::Value::Message(crate::proto::new("Heartbeat")));
        assert_eq!(m.encode_to_vec(), super::HEARTBEAT.to_vec());
    }

    #[test]
    fn meshcore_probe_is_a_device_query() {
        assert_eq!(super::MC_DEVICE_QUERY, [crate::meshcore::CMD_DEVICE_QUERY, crate::meshcore::APP_PROTOCOL]);
    }

    #[test]
    fn recognises_pairing_refusals() {
        assert!(super::needs_pairing("Runtime Error: Encryption is insufficient."));
        assert!(super::needs_pairing("Authentication is insufficient"));
        assert!(!super::needs_pairing("Peripheral no longer available"));
        assert!(!super::needs_pairing("timeout"));
    }
}
