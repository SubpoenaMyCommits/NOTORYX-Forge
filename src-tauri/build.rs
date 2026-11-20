use prost::Message;

fn main() {
    // Compile the vendored Meshtastic protobufs into a descriptor set. Forge uses
    // them dynamically (prost-reflect) so fields newer than these files survive a
    // read -> write round trip untouched.
    let fds = protox::compile(
        [
            "meshtastic/admin.proto",
            "meshtastic/mesh.proto",
            "meshtastic/field_metadata.proto",
        ],
        ["proto"],
    )
    .expect("compile Meshtastic protobufs");
    let out = std::path::PathBuf::from(std::env::var("OUT_DIR").unwrap()).join("meshtastic.bin");
    std::fs::write(out, fds.encode_to_vec()).unwrap();
    println!("cargo:rerun-if-changed=proto");
    tauri_build::build();
}
