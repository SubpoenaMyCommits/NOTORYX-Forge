//! NOTORYX Forge: offline radio programmer for Meshtastic and MeshCore.

pub mod ble;
pub mod esp;
pub mod firmware;
pub mod link;
pub mod meshcore;
pub mod meshtastic;
pub mod proto;
pub mod schema;
pub mod share;
pub mod snapshots;
pub mod update;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

use link::Target;
use meshtastic::{Change, Plan, RadioState, Session, WriteResult};

#[derive(Default)]
struct Forge {
    sessions: Mutex<HashMap<String, Arc<Mutex<Session>>>>,
    mc: Mutex<HashMap<String, Arc<Mutex<meshcore::McSession>>>>,
}

#[derive(Clone, Serialize)]
struct LogLine {
    radio: String,
    level: String,
    msg: String,
    at: String,
}

fn logger(app: &AppHandle, radio: &str) -> impl Fn(&str, &str) + Sync + 'static {
    let app = app.clone();
    let radio = radio.to_string();
    move |level: &str, msg: &str| {
        let _ = app.emit(
            "forge-log",
            LogLine { radio: radio.clone(), level: level.into(), msg: msg.into(), at: chrono::Local::now().format("%H:%M:%S").to_string() },
        );
    }
}

type R<T> = Result<T, String>;
fn err(e: anyhow::Error) -> String {
    format!("{e:#}")
}

fn session(f: &Forge, id: &str) -> R<Arc<Mutex<Session>>> {
    let id = remote_of(id).map_or(id, |(local, _)| local);
    f.sessions.lock().unwrap().get(id).cloned().ok_or_else(|| "That radio isn't connected any more".to_string())
}

/// Radios reached over the mesh have ids like "!1a2b3c4d via /dev/cu.usbmodem1101":
/// the remote node, then the id of the radio on the cable that reaches it.
const VIA: &str = " via ";
fn remote_of(id: &str) -> Option<(&str, u32)> {
    let (node, local) = id.split_once(VIA)?;
    let n = u32::from_str_radix(node.trim().trim_start_matches('!'), 16).ok()?;
    Some((local, n))
}

/// Parse a node id the way people type it: "!1a2b3c4d", "1a2b3c4d" or a decimal node number.
fn parse_node(text: &str) -> R<u32> {
    let t = text.trim();
    let hex = t.trim_start_matches('!');
    let bad = || format!("\"{t}\" isn't a node id. It looks like !1a2b3c4d.");
    if t.starts_with('!') || (hex.len() == 8 && hex.chars().all(|c| c.is_ascii_hexdigit())) {
        return u32::from_str_radix(hex, 16).map_err(|_| bad());
    }
    t.parse::<u32>().map_err(|_| bad())
}

/// Read another radio over the mesh through the radio on the cable (`via`).
#[tauri::command]
async fn remote_open(app: AppHandle, forge: State<'_, Forge>, via: String, node: String) -> R<Connected> {
    let dest = parse_node(&node)?;
    let s = session(&forge, &via)?;
    let id = format!("!{dest:08x}{VIA}{via}");
    let log = logger(&app, &id);
    let dir = data_dir(&app)?;
    let state = blocking(move || {
        let st = s.lock().unwrap().remote_read(dest, &log)?;
        snapshots::save(&dir, &st, "Read over the mesh")?;
        Ok(st)
    })
    .await?;
    Ok(Connected { id, state })
}

/// This radio's public key, for other radios' admin key lists.
#[tauri::command]
fn public_key(forge: State<'_, Forge>, id: String) -> R<Option<String>> {
    Ok(session(&forge, &id)?.lock().unwrap().public_key())
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> anyhow::Result<T> + Send + 'static) -> R<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())?.map_err(err)
}

fn data_dir(app: &AppHandle) -> R<PathBuf> {
    app.path().app_data_dir().map_err(|e| e.to_string())
}

#[tauri::command]
fn schema() -> schema::Schema {
    schema::build()
}

#[tauri::command]
fn list_ports() -> Vec<link::PortInfo> {
    link::list_ports()
}

#[derive(Serialize)]
struct Connected {
    id: String,
    state: RadioState,
}

/// Open a radio and read everything. Each radio gets its own id, so several can
/// be read and written at the same time.
#[tauri::command]
async fn connect(app: AppHandle, forge: State<'_, Forge>, target: Target) -> R<Connected> {
    let id = target.label();
    if forge.sessions.lock().unwrap().contains_key(&id) || forge.mc.lock().unwrap().contains_key(&id) {
        return Err(format!("{id} is already open"));
    }
    let s = Arc::new(Mutex::new(Session::new(target)));
    forge.sessions.lock().unwrap().insert(id.clone(), s.clone());
    let log = logger(&app, &id);
    let dir = data_dir(&app)?;
    let res = blocking(move || {
        let mut s = s.lock().unwrap();
        log("link", &format!("Opening {}", s.target.label()));
        let st = s.read(&log)?;
        meshtastic::ensure_meshtastic(&st)?;
        snapshots::save(&dir, &st, "Read on the bench")?;
        Ok(st)
    })
    .await;
    match res {
        Ok(state) => Ok(Connected { id, state }),
        Err(e) => {
            if let Some(s) = forge.sessions.lock().unwrap().remove(&id) {
                s.lock().unwrap().close();
            }
            Err(e)
        }
    }
}

#[tauri::command]
async fn read(app: AppHandle, forge: State<'_, Forge>, id: String) -> R<RadioState> {
    let s = session(&forge, &id)?;
    let log = logger(&app, &id);
    let dir = data_dir(&app)?;
    let remote = remote_of(&id).map(|(_, n)| n);
    blocking(move || {
        let st = match remote {
            Some(n) => s.lock().unwrap().remote_read(n, &log)?,
            None => s.lock().unwrap().read(&log)?,
        };
        snapshots::save(&dir, &st, if remote.is_some() { "Read over the mesh" } else { "Read again" })?;
        Ok(st)
    })
    .await
}

#[tauri::command]
fn changes(forge: State<'_, Forge>, id: String, plan: Plan) -> R<Vec<Change>> {
    let s = session(&forge, &id)?;
    let s = s.lock().unwrap();
    match remote_of(&id) {
        Some((_, n)) => s.remote_changes(n, &plan),
        None => s.changes(&plan),
    }
    .map_err(err)
}

#[tauri::command]
async fn write(app: AppHandle, forge: State<'_, Forge>, id: String, plan: Plan) -> R<WriteResult> {
    let s = session(&forge, &id)?;
    let log = logger(&app, &id);
    let dir = data_dir(&app)?;
    let remote = remote_of(&id).map(|(_, n)| n);
    blocking(move || {
        let r = match remote {
            Some(n) => s.lock().unwrap().remote_write(n, &plan, &log)?,
            None => s.lock().unwrap().write(&plan, &log)?,
        };
        if let Some(after) = &r.after {
            snapshots::save(&dir, after, "After edit")?;
        }
        Ok(r)
    })
    .await
}

#[tauri::command]
fn disconnect(forge: State<'_, Forge>, id: String) {
    if remote_of(&id).is_some() {
        return; // nothing to close: the radio on the cable stays open
    }
    if let Some(s) = forge.sessions.lock().unwrap().remove(&id) {
        if let Ok(mut s) = s.try_lock() {
            s.close();
        }
    }
}

#[tauri::command]
fn snapshot_list(app: AppHandle, node_id: Option<String>) -> R<Vec<snapshots::Entry>> {
    snapshots::list(&data_dir(&app)?, node_id.as_deref()).map_err(err)
}

#[tauri::command]
fn snapshot_load(app: AppHandle, file: String) -> R<snapshots::Snapshot> {
    snapshots::load(&data_dir(&app)?, &file).map_err(err)
}

fn firmware_dirs(app: &AppHandle) -> Vec<(PathBuf, &'static str)> {
    let mut v = Vec::new();
    if let Ok(r) = app.path().resource_dir() {
        v.push((r.join("firmware"), "built-in"));
    }
    if let Ok(d) = app.path().app_data_dir() {
        v.push((d.join("firmware"), "imported"));
    }
    v
}

#[tauri::command]
fn firmware_packs(app: AppHandle) -> Vec<firmware::Pack> {
    firmware::packs(&firmware_dirs(&app))
}

#[tauri::command]
async fn firmware_import(app: AppHandle, zip: String) -> R<String> {
    let dest = data_dir(&app)?.join("firmware");
    blocking(move || {
        std::fs::create_dir_all(&dest)?;
        Ok(firmware::import_zip(std::path::Path::new(&zip), &dest)?.display().to_string())
    })
    .await
}

#[tauri::command]
fn uf2_drives() -> Vec<firmware::Uf2Drive> {
    firmware::uf2_drives()
}

#[tauri::command]
async fn flash_uf2(pack_root: String, file: String, sha256: String, drive: String) -> R<()> {
    blocking(move || firmware::flash_uf2(std::path::Path::new(&pack_root), &file, &sha256, std::path::Path::new(&drive))).await
}

/// Look for Bluetooth radios nearby.
#[tauri::command]
async fn ble_scan(secs: Option<u64>) -> R<Vec<ble::BleRadio>> {
    blocking(move || ble::scan(secs.unwrap_or(5).clamp(2, 15))).await
}

#[tauri::command]
fn esp_plan(system: String, target: serde_json::Value, platform: String, mode: esp::Mode) -> R<esp::EspPlan> {
    esp::plan(&system, &target, &platform, mode).map_err(err)
}

fn port_in_use(f: &Forge, port: &str) -> bool {
    let mt = f.sessions.lock().unwrap().values().any(|s| match s.try_lock() {
        Ok(s) => matches!(&s.target, Target::Serial { port: p } if p == port),
        Err(_) => true,
    });
    mt || f.mc.lock().unwrap().contains_key(port)
}

// ---------- MeshCore ----------

#[derive(Serialize)]
struct McConnected {
    id: String,
    state: meshcore::McState,
}

fn mc_session(f: &Forge, id: &str) -> R<Arc<Mutex<meshcore::McSession>>> {
    f.mc.lock().unwrap().get(id).cloned().ok_or_else(|| "That radio isn't connected any more".to_string())
}

#[tauri::command]
async fn mc_connect(app: AppHandle, forge: State<'_, Forge>, target: Target) -> R<McConnected> {
    let id = target.label();
    if forge.mc.lock().unwrap().contains_key(&id) || forge.sessions.lock().unwrap().contains_key(&id) {
        return Err(format!("{id} is already open"));
    }
    let s = Arc::new(Mutex::new(meshcore::McSession::new(target)));
    forge.mc.lock().unwrap().insert(id.clone(), s.clone());
    let log = logger(&app, &id);
    let dir = data_dir(&app)?;
    let res = blocking(move || {
        let mut s = s.lock().unwrap();
        log("link", &format!("Opening {} (MeshCore)", s.target.label()));
        let st = s.read(&log)?;
        snapshots::save_mc(&dir, &st, "Read on the bench")?;
        Ok(st)
    })
    .await;
    match res {
        Ok(state) => Ok(McConnected { id, state }),
        Err(e) => {
            if let Some(s) = forge.mc.lock().unwrap().remove(&id) {
                s.lock().unwrap().close();
            }
            Err(e)
        }
    }
}

#[tauri::command]
async fn mc_read(app: AppHandle, forge: State<'_, Forge>, id: String) -> R<meshcore::McState> {
    let s = mc_session(&forge, &id)?;
    let log = logger(&app, &id);
    let dir = data_dir(&app)?;
    blocking(move || {
        let st = s.lock().unwrap().read(&log)?;
        snapshots::save_mc(&dir, &st, "Read again")?;
        Ok(st)
    })
    .await
}

#[tauri::command]
fn mc_changes(forge: State<'_, Forge>, id: String, plan: meshcore::McPlan) -> R<Vec<meshcore::McChange>> {
    mc_session(&forge, &id)?.lock().unwrap().changes(&plan).map_err(err)
}

#[tauri::command]
async fn mc_write(app: AppHandle, forge: State<'_, Forge>, id: String, plan: meshcore::McPlan) -> R<meshcore::McWriteResult> {
    let s = mc_session(&forge, &id)?;
    let log = logger(&app, &id);
    let dir = data_dir(&app)?;
    blocking(move || {
        let r = s.lock().unwrap().write(&plan, &log)?;
        if let Some(after) = &r.after {
            snapshots::save_mc(&dir, after, "After edit")?;
        }
        Ok(r)
    })
    .await
}

#[tauri::command]
fn mc_disconnect(forge: State<'_, Forge>, id: String) {
    if let Some(s) = forge.mc.lock().unwrap().remove(&id) {
        if let Ok(mut s) = s.try_lock() {
            s.close();
        }
    }
}

#[tauri::command]
fn mc_snapshot_load(app: AppHandle, file: String) -> R<snapshots::McSnapshot> {
    snapshots::load_mc(&data_dir(&app)?, &file).map_err(err)
}

#[tauri::command]
async fn esp_identify(forge: State<'_, Forge>, port: String) -> R<esp::EspResult> {
    if port_in_use(&forge, &port) {
        return Err("That port is open as a radio. Close it on the Radios tab first.".into());
    }
    blocking(move || esp::identify(&port)).await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn esp_flash(
    app: AppHandle,
    forge: State<'_, Forge>,
    pack_root: String,
    port: String,
    system: String,
    target: serde_json::Value,
    platform: String,
    mode: esp::Mode,
) -> R<esp::EspResult> {
    if port_in_use(&forge, &port) {
        return Err("That port is open as a radio. Close it on the Radios tab first.".into());
    }
    // The plan is worked out again here, from the pack, not taken from the window.
    let plan = esp::plan(&system, &target, &platform, mode).map_err(err)?;
    blocking(move || {
        let mut cb = |p: esp::EspProgress| {
            let _ = app.emit("forge-flash", p);
        };
        esp::flash(std::path::Path::new(&pack_root), &port, &plan, &mut cb)
    })
    .await
}

// ---------- New firmware ----------

/// Look for a newer firmware pack online (only latest.json is fetched).
#[tauri::command]
async fn firmware_latest() -> R<update::Latest> {
    blocking(update::check_latest).await
}

/// Download, check and import the pack `latest.json` describes.
#[tauri::command]
async fn firmware_download(app: AppHandle, latest: update::Latest) -> R<String> {
    let dest = data_dir(&app)?.join("firmware");
    blocking(move || {
        let mut cb = |p: update::DownloadProgress| {
            let _ = app.emit("forge-pack-download", p);
        };
        Ok(update::download_pack(&latest, &dest, &mut cb)?.display().to_string())
    })
    .await
}

/// The board's entry in the pack itself (not what the window sent).
fn pack_target(pack_root: &std::path::Path, system: &str, board: &str, variant: Option<&str>) -> anyhow::Result<serde_json::Value> {
    let m: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(pack_root.join("manifest.json"))?)?;
    let sys = m["systems"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|s| s["system"] == system)
        .ok_or_else(|| anyhow::anyhow!("The firmware pack has no {system} firmware"))?;
    sys["targets"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|t| t["board"] == board && variant.filter(|v| !v.is_empty()).is_none_or(|v| t["variant"] == v))
        .cloned()
        .ok_or_else(|| anyhow::anyhow!("The firmware pack has nothing for the {board}"))
}

#[derive(Serialize)]
struct UpdateStarted {
    /// "esp": flashed over serial. "uf2": copied to the board's update drive.
    /// "needs_reset": the board didn't switch to update mode by itself.
    method: String,
    port: String,
}

/// Update an open radio to the pack's firmware for its board, keeping its
/// settings. The radio is closed first; the window reconnects afterwards.
#[tauri::command]
async fn firmware_update(
    app: AppHandle,
    forge: State<'_, Forge>,
    id: String,
    system: String,
    pack_root: String,
    board: String,
    variant: Option<String>,
) -> R<UpdateStarted> {
    let root = PathBuf::from(&pack_root);
    let t = pack_target(&root, &system, &board, variant.as_deref()).map_err(err)?;
    let files: Vec<String> = t["files"].as_array().into_iter().flatten().filter_map(|f| f["part"].as_str().map(String::from)).collect();
    let uf2 = files.iter().any(|p| p == "uf2");
    let esp = files.iter().any(|p| p == "app0" || p == "app");
    if !uf2 && !esp {
        return Err(format!("Forge can't update the {board} by itself. Use the board maker's tool."));
    }
    let log = logger(&app, &id);
    let (port, mt) = if system == "meshtastic" {
        let s = forge.sessions.lock().unwrap().remove(&id).ok_or("That radio isn't open any more")?;
        let port = match &s.lock().unwrap().target {
            Target::Serial { port } => port.clone(),
            _ => {
                forge.sessions.lock().unwrap().insert(id.clone(), s.clone());
                return Err("Firmware updates need a USB cable. Connect the radio by USB and open it again.".into());
            }
        };
        (port, Some(s))
    } else {
        let s = forge.mc.lock().unwrap().remove(&id).ok_or("That radio isn't open any more")?;
        let port = match &s.lock().unwrap().target {
            Target::Serial { port } => port.clone(),
            _ => {
                forge.mc.lock().unwrap().insert(id.clone(), s.clone());
                return Err("Firmware updates need a USB cable. Connect the radio by USB and open it again.".into());
            }
        };
        s.lock().unwrap().close();
        (port, None)
    };
    blocking(move || {
        if !uf2 {
            if let Some(s) = &mt {
                s.lock().unwrap().close();
            }
            std::thread::sleep(std::time::Duration::from_millis(500));
            let platform = t["platform"].as_str().unwrap_or("").to_string();
            let plan = esp::plan(&system, &t, &platform, esp::Mode::Update)?;
            log("firmware", &format!("Updating over USB: {}", plan.steps.iter().map(|s| s.what.as_str()).collect::<Vec<_>>().join(", ")));
            let app2 = app.clone();
            let mut cb = move |p: esp::EspProgress| {
                let _ = app2.emit("forge-flash", p);
            };
            esp::flash(&root, &port, &plan, &mut cb)?;
            log("firmware", "Written and checked; the radio is restarting");
            return Ok(UpdateStarted { method: "esp".into(), port });
        }
        let before: Vec<PathBuf> = firmware::uf2_drives().into_iter().map(|d| d.path).collect();
        match &mt {
            Some(s) => s.lock().unwrap().enter_update_mode(&log)?,
            None => {
                std::thread::sleep(std::time::Duration::from_millis(500));
                log("firmware", "Asking the radio to restart into update mode");
                update::touch_1200(&port)?;
            }
        }
        let Some(drive) = update::wait_new_uf2(&before, std::time::Duration::from_secs(20)) else {
            log("warn", "The board didn't switch to update mode by itself");
            return Ok(UpdateStarted { method: "needs_reset".into(), port });
        };
        let f = t["files"].as_array().into_iter().flatten().find(|f| f["part"] == "uf2").cloned().unwrap_or_default();
        log("firmware", &format!("Copying the update to {}", drive.name));
        firmware::flash_uf2(&root, f["file"].as_str().unwrap_or(""), f["sha256"].as_str().unwrap_or(""), &drive.path)?;
        log("firmware", "Copied; the radio is restarting into the new firmware");
        Ok(UpdateStarted { method: "uf2".into(), port })
    })
    .await
}

/// Kit files hold shared channel keys, so they're written for your eyes only
/// (0600 on Mac/Linux) and only with the kit extension, at a path you picked.
fn kit_path(path: &str) -> R<PathBuf> {
    let p = PathBuf::from(path);
    match p.extension().and_then(|e| e.to_str()) {
        Some("forgekit") => Ok(p),
        _ => Err("Kit files end in .forgekit".into()),
    }
}

#[tauri::command]
fn kit_save(path: String, text: String) -> R<()> {
    let p = kit_path(&path)?;
    let tmp = p.with_extension("forgekit.tmp");
    std::fs::write(&tmp, text.as_bytes()).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600));
    }
    std::fs::rename(&tmp, &p).map_err(|e| e.to_string())
}

/// A share link (and QR code text) for a radio's channels, optionally with its radio settings.
#[tauri::command]
fn channel_url(channels: Vec<serde_json::Value>, lora: Option<serde_json::Value>) -> R<String> {
    share::channel_url(&channels, lora.as_ref()).map_err(|e| format!("{e:#}"))
}

/// The channels (and radio settings) inside a share link.
#[tauri::command]
fn parse_channel_url(text: String) -> R<serde_json::Value> {
    share::parse_channel_url(&text).map_err(|e| format!("{e:#}"))
}

/// File types Forge writes for you to keep or share: fleet lists, printable
/// radio cards and settings templates. Anything else is refused.
const EXPORT_TYPES: &[&str] = &["csv", "html", "json", "forgetemplate"];

#[tauri::command]
fn export_save(path: String, text: String) -> R<()> {
    let p = PathBuf::from(&path);
    let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    if !EXPORT_TYPES.contains(&ext.as_str()) {
        return Err(format!("Forge only saves {} files here", EXPORT_TYPES.join(", ")));
    }
    let tmp = p.with_extension(format!("{ext}.tmp"));
    std::fs::write(&tmp, text.as_bytes()).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600));
    }
    std::fs::rename(&tmp, &p).map_err(|e| e.to_string())
}

/// Read back a file Forge saved for sharing (a settings template). Small files only.
#[tauri::command]
fn export_load(path: String) -> R<String> {
    let p = PathBuf::from(&path);
    let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    if !["forgetemplate", "json"].contains(&ext.as_str()) {
        return Err("Choose a Forge template (.forgetemplate)".into());
    }
    let len = std::fs::metadata(&p).map_err(|e| e.to_string())?.len();
    if len > 2_000_000 {
        return Err("That file is too big to be a Forge template".into());
    }
    std::fs::read_to_string(&p).map_err(|e| e.to_string())
}

#[tauri::command]
fn kit_load(path: String) -> R<String> {
    let p = kit_path(&path)?;
    let len = std::fs::metadata(&p).map_err(|e| e.to_string())?.len();
    if len > 256 * 1024 {
        return Err("That file is too big to be a kit file.".into());
    }
    std::fs::read_to_string(&p).map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(Forge::default())
        .invoke_handler(tauri::generate_handler![
            schema,
            list_ports,
            connect,
            read,
            changes,
            write,
            disconnect,
            snapshot_list,
            snapshot_load,
            export_save,
            channel_url,
            parse_channel_url,
            export_load,
            remote_open,
            public_key,
            firmware_packs,
            firmware_import,
            uf2_drives,
            flash_uf2,
            esp_plan,
            esp_identify,
            esp_flash,
            ble_scan,
            mc_connect,
            mc_read,
            mc_changes,
            mc_write,
            mc_disconnect,
            mc_snapshot_load,
            kit_save,
            kit_load,
            firmware_latest,
            firmware_download,
            firmware_update
        ])
        .run(tauri::generate_context!())
        .expect("error while running NOTORYX Forge");
}

#[cfg(test)]
mod remote_id_tests {
    use super::*;

    #[test]
    fn remote_ids_and_node_ids_parse() {
        assert_eq!(remote_of("!1a2b3c4d via /dev/cu.usbmodem1101"), Some(("/dev/cu.usbmodem1101", 0x1a2b3c4d)));
        assert_eq!(remote_of("/dev/cu.usbmodem1101"), None);
        assert_eq!(parse_node("!1a2b3c4d"), Ok(0x1a2b3c4d));
        assert_eq!(parse_node("1A2B3C4D"), Ok(0x1a2b3c4d));
        assert_eq!(parse_node("439041101"), Ok(439041101));
        assert!(parse_node("hill").is_err());
    }
}
