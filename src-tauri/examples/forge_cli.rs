//! Bench tool for testing Forge's radio code without the app window.
//!
//!   cargo run --example forge_cli -- ports
//!   cargo run --example forge_cli -- listen <port> [seconds]     (sends nothing)
//!   cargo run --example forge_cli -- read <port|host:4403>
//!   cargo run --example forge_cli -- get <port> <area.section.field>      (read-only)
//!   cargo run --example forge_cli -- set <port> <area.section.field> <json value> [--yes]
//!       Without --yes it only prints the change. With --yes it writes and reads back.
//!   cargo run --example forge_cli -- snap <port> <out.json>
//!       Reads the radio and saves its full state (keys included) to a private file.
//!   cargo run --example forge_cli -- apply <port> <plan.json> [--yes]
//!       Writes a plan made by the app's logic (for example a team kit), then reads back.
//!   cargo run --example forge_cli -- mc-read <port>                  (MeshCore, read-only)
//!   cargo run --example forge_cli -- mc-snap <port> <out.json>       (MeshCore, keys included, private file)
//!   cargo run --example forge_cli -- mc-apply <port> <plan.json> [--yes]
//!   cargo run --example forge_cli -- ble-scan [seconds]              (lists nearby radios; sends nothing)
//!   Any <port> may also be ble:<id> for a radio found by ble-scan.
//!   cargo run --example forge_cli -- esp-info <port>                 (chip and flash size)
//!   cargo run --example forge_cli -- esp-backup <port> <out.bin>     (whole flash, private file)
//!   cargo run --example forge_cli -- esp-restore <port> <backup.bin> --yes
//!   cargo run --example forge_cli -- esp-flash <port> <pack dir> <meshtastic|meshcore> <board> <update|full> [variant] --yes
//!
//! Secrets (keys, passwords) are never printed.

use std::time::{Duration, Instant};

use forge_lib::link::{list_ports, Chunk, Link, Target};
use forge_lib::meshtastic::{Plan, Session};
use serde_json::Value;

fn target(s: &str) -> Target {
    if let Some(id) = s.strip_prefix("ble:") {
        return Target::Ble { id: id.into(), name: "Bluetooth radio".into() };
    }
    if s.starts_with('/') || s.starts_with("COM") {
        Target::Serial { port: s.into() }
    } else {
        let (h, p) = s.split_once(':').unwrap_or((s, "4403"));
        Target::Tcp { host: h.into(), port: p.parse().ok() }
    }
}

fn log(level: &str, msg: &str) {
    if level == "radio" {
        return; // radio debug text is noisy; `listen` shows it
    }
    eprintln!("[{level}] {msg}");
}

fn redact(mut v: Value) -> Value {
    match &mut v {
        Value::Object(o) => {
            for (k, x) in o.iter_mut() {
                if k.contains("psk") || k.contains("private_key") || k.contains("password") {
                    *x = Value::String("<hidden>".into());
                } else {
                    *x = redact(x.take());
                }
            }
        }
        Value::Array(a) => a.iter_mut().for_each(|x| *x = redact(x.take())),
        _ => {}
    }
    v
}

fn main() -> anyhow::Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        Some("ports") => {
            for p in list_ports() {
                println!("{}  {}  vid={:?} pid={:?}", p.port, p.label, p.vid, p.pid);
            }
        }
        Some("listen") => {
            let secs: u64 = args.get(2).and_then(|s| s.parse().ok()).unwrap_or(5);
            let mut l = Link::open_passive(&target(&args[1]))?;
            let until = Instant::now() + Duration::from_secs(secs);
            let (mut frames, mut lines) = (0, 0);
            while Instant::now() < until {
                match l.next(Duration::from_millis(300))? {
                    Some(Chunk::Text(t)) => {
                        lines += 1;
                        if lines <= 15 {
                            println!("text: {t}");
                        }
                    }
                    Some(Chunk::Frame(f)) => {
                        frames += 1;
                        println!("frame: {} bytes", f.len());
                    }
                    None => {}
                }
            }
            println!("heard {lines} text lines and {frames} frames in {secs}s (nothing sent)");
        }
        Some("read") => {
            let mut s = Session::new(target(&args[1]));
            let st = s.read(&log)?;
            println!("node {}  fw {}  hw {}", st.node_id, st.metadata["firmware_version"], st.metadata["hw_model"]);
            println!("owner {}", redact(st.owner.clone()));
            println!("config sections: {:?}", st.config.keys().collect::<Vec<_>>());
            println!("module sections: {:?}", st.module_config.keys().collect::<Vec<_>>());
            println!("lora {}", redact(st.config["lora"].clone()));
            for c in &st.channels {
                println!("channel {}", redact(c.clone()));
            }
            s.close();
        }
        Some("pack-latest") => {
            let l = forge_lib::update::check_latest()?;
            println!("{} · {} bytes · {}", l.pack_id, l.size, l.url);
        }
        Some("pack-download") => {
            let l = forge_lib::update::check_latest()?;
            let mut last = 0u64;
            let root = forge_lib::update::download_pack(&l, std::path::Path::new(&args[1]), &mut |p| {
                if p.stage != "downloading" || p.done >= last + (100 << 20) {
                    eprintln!("[{}] {} / {} MB", p.stage, p.done >> 20, p.total >> 20);
                    last = p.done;
                }
            })?;
            println!("imported to {}", root.display());
        }
        Some("mt-update") => {
            // Firmware update the way the app does it on nRF52/RP2040: ask the radio to
            // switch to update mode, copy the board's UF2 from the pack, open it again.
            let (port, dir) = (&args[1], std::path::Path::new(&args[2]));
            let mut s = Session::new(target(port));
            let before = s.read(&log)?;
            let pio = before.my_info["pio_env"].as_str().unwrap_or("").to_string();
            let m: Value = serde_json::from_str(&std::fs::read_to_string(dir.join("manifest.json"))?)?;
            let sys = m["systems"].as_array().unwrap().iter().find(|x| x["system"] == "meshtastic").ok_or_else(|| anyhow::anyhow!("no Meshtastic in pack"))?;
            let t = sys["targets"].as_array().unwrap().iter().find(|t| t["board"] == pio.as_str()).ok_or_else(|| anyhow::anyhow!("no {pio} in pack"))?;
            let f = t["files"].as_array().unwrap().iter().find(|f| f["part"] == "uf2").ok_or_else(|| anyhow::anyhow!("{pio} has no UF2 file"))?;
            println!("node {} board {} fw {} -> pack {}", before.node_id, pio, before.metadata["firmware_version"], sys["version"]);
            if !args.iter().any(|a| a == "--yes") {
                println!("Dry run: nothing sent. Add --yes to update.");
                s.close();
                return Ok(());
            }
            let drives: Vec<std::path::PathBuf> = forge_lib::firmware::uf2_drives().into_iter().map(|d| d.path).collect();
            let t0 = Instant::now();
            s.enter_update_mode(&log)?;
            drop(s);
            let Some(drive) = forge_lib::update::wait_new_uf2(&drives, Duration::from_secs(20)) else {
                anyhow::bail!("No update drive appeared within 20 s; the radio needs a double-tap of reset");
            };
            println!("update drive {} after {:.1} s", drive.name, t0.elapsed().as_secs_f32());
            forge_lib::firmware::flash_uf2(dir, f["file"].as_str().unwrap(), f["sha256"].as_str().unwrap(), &drive.path)?;
            println!("copied {} after {:.1} s", f["file"], t0.elapsed().as_secs_f32());
            let until = Instant::now() + Duration::from_secs(120);
            std::thread::sleep(Duration::from_secs(4));
            let after = loop {
                let mut s2 = Session::new(target(port));
                match s2.read(&log) {
                    Ok(st) => {
                        s2.close();
                        break st;
                    }
                    Err(e) if Instant::now() < until => {
                        eprintln!("[wait] {e:#}");
                        std::thread::sleep(Duration::from_secs(3));
                    }
                    Err(e) => return Err(e),
                }
            };
            println!("back after {:.1} s: fw {}", t0.elapsed().as_secs_f32(), after.metadata["firmware_version"]);
            let same = before.owner["long_name"] == after.owner["long_name"] && before.config.get("lora") == after.config.get("lora") && before.channels == after.channels;
            println!("settings kept: {same}");
        }
        Some("get") => {
            // Read-only: print one field.
            let mut s = Session::new(target(&args[1]));
            let st = s.read(&log)?;
            let mut parts = args[2].split('.');
            let (area, section, field) = (parts.next().unwrap(), parts.next().unwrap(), parts.next().unwrap());
            let sec = if area == "config" { &st.config[section] } else { &st.module_config[section] };
            println!("{} = {}", args[2], redact(sec[field].clone()));
            s.close();
        }
        Some("set") => {
            let (path, raw) = (&args[2], &args[3]);
            let value: Value = serde_json::from_str(raw)?;
            let mut s = Session::new(target(&args[1]));
            let st = s.read(&log)?;
            let mut parts = path.split('.');
            let (area, section, field) = (parts.next().unwrap(), parts.next().unwrap(), parts.next().unwrap());
            let mut plan = Plan::default();
            let mut sec = match area {
                "config" => st.config[section].clone(),
                "module_config" => st.module_config[section].clone(),
                _ => anyhow::bail!("only config.* and module_config.* here"),
            };
            println!("{path}: {} -> {value}", sec[field]);
            sec[field] = value;
            if area == "config" {
                plan.config.insert(section.into(), sec);
            } else {
                plan.module_config.insert(section.into(), sec);
            }
            for c in s.changes(&plan)? {
                println!("change {} : {} -> {}", c.path, c.from, c.to);
            }
            if !args.iter().any(|a| a == "--yes") {
                println!("Dry run: nothing written. Add --yes to write this change.");
                s.close();
                return Ok(());
            }
            let r = s.write(&plan, &log)?;
            println!("written {} message(s), acked {}, verified {}", r.written, r.acked, r.verified);
            for m in &r.mismatches {
                println!("MISMATCH {} : radio has {} wanted {}", m.path, m.from, m.to);
            }
            s.close();
        }
        Some("snap") => {
            let mut s = Session::new(target(&args[1]));
            let st = s.read(&log)?;
            s.close();
            let out = std::path::Path::new(&args[2]);
            let tmp = out.with_extension("tmp");
            std::fs::write(&tmp, serde_json::to_vec_pretty(&st)?)?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600))?;
            }
            std::fs::rename(&tmp, out)?;
            println!("saved {} ({}, {})", out.display(), st.node_id, st.owner["long_name"]);
        }
        Some("apply") => {
            let plan: Plan = serde_json::from_str(&std::fs::read_to_string(&args[2])?)?;
            let mut s = Session::new(target(&args[1]));
            s.read(&log)?;
            let changes = s.changes(&plan)?;
            for c in &changes {
                let hide = c.path.contains("psk") || c.path.contains("private_key") || c.path.contains("password");
                if hide {
                    println!("change {} : <hidden> -> <hidden>", c.path);
                } else {
                    println!("change {} : {} -> {}", c.path, c.from, c.to);
                }
            }
            println!("{} change(s)", changes.len());
            if !args.iter().any(|a| a == "--yes") {
                println!("Dry run: nothing written. Add --yes to write this plan.");
                s.close();
                return Ok(());
            }
            let r = s.write(&plan, &log)?;
            println!("written {} message(s), acked {}, verified {}", r.written, r.acked, r.verified);
            for m in &r.mismatches {
                println!("MISMATCH {} : radio has {} wanted {}", m.path, m.from, m.to);
            }
            s.close();
        }
        Some("mc-read") => {
            let mut s = forge_lib::meshcore::McSession::new(target(&args[1]));
            let st = s.read(&log)?;
            println!("{} node {} fw {} ({}) board {} protocol {}", st.kind, st.node_id, st.firmware, st.build_date, st.board, st.protocol);
            for (k, v) in &st.settings {
                let hide = forge_lib::meshcore::key(k).is_some_and(|d| d.secret);
                println!("  {k} = {}", if hide { "<hidden>" } else { v });
            }
            for c in &st.channels {
                println!("  channel {} {:?} key <hidden>", c.index, c.name);
            }
            if st.kind == "companion" {
                println!("  max channels {}, max tx {:?}, pin set {}", st.max_channels, st.max_tx, st.ble_pin.is_some_and(|p| p != 0));
            }
        }
        Some("mc-snap") => {
            let mut s = forge_lib::meshcore::McSession::new(target(&args[1]));
            let st = s.read(&log)?;
            let out = std::path::Path::new(&args[2]);
            let tmp = out.with_extension("tmp");
            std::fs::write(&tmp, serde_json::to_vec_pretty(&st)?)?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600))?;
            }
            std::fs::rename(&tmp, out)?;
            println!("saved {} ({} {})", out.display(), st.kind, st.node_id);
        }
        Some("mc-apply") => {
            let plan: forge_lib::meshcore::McPlan = serde_json::from_str(&std::fs::read_to_string(&args[2])?)?;
            let mut s = forge_lib::meshcore::McSession::new(target(&args[1]));
            s.read(&log)?;
            let changes = s.changes(&plan)?;
            for c in &changes {
                println!("change {} : {} -> {}", c.path, c.from, c.to);
            }
            println!("{} change(s)", changes.len());
            if !args.iter().any(|a| a == "--yes") {
                println!("Dry run: nothing written. Add --yes to write this plan.");
                return Ok(());
            }
            let r = s.write(&plan, &log)?;
            println!("written {}, verified {}, restarted {}", r.written, r.verified, r.restarted);
            for m in &r.mismatches {
                println!("MISMATCH {} : radio has {} wanted {}", m.path, m.from, m.to);
            }
        }
        Some("ble-scan") => {
            let secs: u64 = args.get(1).and_then(|s| s.parse().ok()).unwrap_or(6);
            if args.iter().any(|a| a == "--all") {
                let all = forge_lib::ble::scan_all(secs)?;
                println!("heard {} Bluetooth devices", all.len());
                for (name, services, rssi) in all.iter().filter(|(n, s, _)| !n.is_empty() || !s.is_empty()) {
                    println!("  {name:?} rssi {rssi:?} services {}", services.iter().map(|u| u.to_string()[..8].to_string()).collect::<Vec<_>>().join(","));
                }
                return Ok(());
            }
            for r in forge_lib::ble::scan(secs)? {
                println!("{}  {:?}  {}  rssi {:?}", r.system, r.name, r.id, r.rssi);
            }
        }
        Some("esp-info") => {
            let r = forge_lib::esp::identify(&args[1])?;
            println!("chip {}  flash {} MB  mac {:?}", r.chip, r.flash_bytes >> 20, r.mac);
        }
        Some("esp-backup") => {
            let r = forge_lib::esp::backup(&args[1], std::path::Path::new(&args[2]))?;
            println!("saved {} MB from the {} to {}", r.flash_bytes >> 20, r.chip, args[2]);
        }
        Some("esp-restore") => {
            if !args.iter().any(|a| a == "--yes") {
                anyhow::bail!("This overwrites the whole board. Add --yes.");
            }
            let mut last = 0;
            let mut cb = |p: forge_lib::esp::EspProgress| esp_progress(&p, &mut last);
            let r = forge_lib::esp::restore(&args[1], std::path::Path::new(&args[2]), &mut cb)?;
            println!("restored the {} ({} MB)", r.chip, r.flash_bytes >> 20);
        }
        Some("esp-flash") => {
            let (port, dir, system, board, mode) = (&args[1], std::path::Path::new(&args[2]), &args[3], &args[4], &args[5]);
            let variant = args.get(6).filter(|a| !a.starts_with("--"));
            let mode = if mode == "full" { forge_lib::esp::Mode::Full } else { forge_lib::esp::Mode::Update };
            let m: Value = serde_json::from_str(&std::fs::read_to_string(dir.join("manifest.json"))?)?;
            let sys = m["systems"].as_array().unwrap().iter().find(|s| s["system"] == system.as_str()).ok_or_else(|| anyhow::anyhow!("no {system} in pack"))?;
            let t = sys["targets"]
                .as_array()
                .unwrap()
                .iter()
                .find(|t| t["board"] == board.as_str() && variant.is_none_or(|v| t["variant"] == v.as_str()))
                .ok_or_else(|| anyhow::anyhow!("no {board} in pack"))?;
            let plan = forge_lib::esp::plan(system, t, t["platform"].as_str().unwrap_or(""), mode)?;
            for s in &plan.steps {
                println!("{} at 0x{:x} ({} bytes)", s.what, s.addr, s.size);
            }
            if !args.iter().any(|a| a == "--yes") {
                println!("Dry run: nothing written. Add --yes to flash.");
                return Ok(());
            }
            let mut last = 0;
            let mut cb = |p: forge_lib::esp::EspProgress| esp_progress(&p, &mut last);
            let r = forge_lib::esp::flash(dir, port, &plan, &mut cb)?;
            println!("flashed {} part(s) on the {} ({} MB)", r.written, r.chip, r.flash_bytes >> 20);
        }
        _ => eprintln!("usage: forge_cli ports | listen <port> [secs] | read <port> | get <port> <path> | set <port> <path> <json> [--yes] | snap <port> <out.json> | apply <port> <plan.json> [--yes]"),
    }
    Ok(())
}

fn esp_progress(p: &forge_lib::esp::EspProgress, last: &mut usize) {
    let pct = (p.done * 100).checked_div(p.total).unwrap_or(0);
    if p.stage != "writing" || pct >= *last + 20 || pct == 100 {
        eprintln!("[{}] part {}/{} {}%", p.stage, p.step, p.steps, pct);
        *last = if p.stage == "writing" { pct } else { 0 };
    }
}
