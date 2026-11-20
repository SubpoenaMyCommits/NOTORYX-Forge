//! NOTORYX Forge: offline radio programmer for Meshtastic and MeshCore.

pub mod firmware;
pub mod link;
pub mod meshtastic;
pub mod proto;
pub mod schema;
pub mod snapshots;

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
    f.sessions.lock().unwrap().get(id).cloned().ok_or_else(|| "That radio isn't connected any more".to_string())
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
    if forge.sessions.lock().unwrap().contains_key(&id) {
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
    blocking(move || {
        let st = s.lock().unwrap().read(&log)?;
        snapshots::save(&dir, &st, "Read again")?;
        Ok(st)
    })
    .await
}

#[tauri::command]
fn changes(forge: State<'_, Forge>, id: String, plan: Plan) -> R<Vec<Change>> {
    session(&forge, &id)?.lock().unwrap().changes(&plan).map_err(err)
}

#[tauri::command]
async fn write(app: AppHandle, forge: State<'_, Forge>, id: String, plan: Plan) -> R<WriteResult> {
    let s = session(&forge, &id)?;
    let log = logger(&app, &id);
    let dir = data_dir(&app)?;
    blocking(move || {
        let r = s.lock().unwrap().write(&plan, &log)?;
        if let Some(after) = &r.after {
            snapshots::save(&dir, after, "After edit")?;
        }
        Ok(r)
    })
    .await
}

#[tauri::command]
fn disconnect(forge: State<'_, Forge>, id: String) {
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
            firmware_packs,
            firmware_import,
            uf2_drives,
            flash_uf2
        ])
        .run(tauri::generate_context!())
        .expect("error while running NOTORYX Forge");
}
