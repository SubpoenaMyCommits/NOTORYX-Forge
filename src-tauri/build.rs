fn main() {
    // Compile the vendored Meshtastic protobufs into a descriptor set. Forge uses
    // them dynamically (prost-reflect) so fields newer than these files survive a
    // read -> write round trip untouched. Encoding through the compiler keeps the
    // custom `field_metadata` options (labels, units, limits) the editor shows.
    let mut c = protox::Compiler::new(["proto"]).expect("protobuf include path");
    c.include_imports(true);
    c.open_files(["meshtastic/admin.proto", "meshtastic/mesh.proto", "meshtastic/field_metadata.proto"])
        .expect("compile Meshtastic protobufs");
    let out = std::path::PathBuf::from(std::env::var("OUT_DIR").unwrap()).join("meshtastic.bin");
    std::fs::write(out, c.encode_file_descriptor_set()).unwrap();
    println!("cargo:rerun-if-changed=proto");
    tauri_build::build();
}
