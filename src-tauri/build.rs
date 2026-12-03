fn main() {
    // macOS stops any program that uses Bluetooth without a usage text. The app
    // bundle gets it from Info.plist; the bench tool gets the same file embedded.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        let plist = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("Info.plist");
        println!("cargo:rerun-if-changed=Info.plist");
        println!("cargo:rustc-link-arg-examples=-Wl,-sectcreate,__TEXT,__info_plist,{}", plist.display());
    }
    // Compile the vendored Meshtastic protobufs into a descriptor set. Forge uses
    // them dynamically (prost-reflect) so fields newer than these files survive a
    // read -> write round trip untouched. Encoding through the compiler keeps the
    // custom `field_metadata` options (labels, units, limits) the editor shows.
    let mut c = protox::Compiler::new(["proto"]).expect("protobuf include path");
    c.include_imports(true);
    c.open_files(["meshtastic/admin.proto", "meshtastic/mesh.proto", "meshtastic/apponly.proto", "meshtastic/field_metadata.proto"])
        .expect("compile Meshtastic protobufs");
    let out = std::path::PathBuf::from(std::env::var("OUT_DIR").unwrap()).join("meshtastic.bin");
    std::fs::write(out, c.encode_file_descriptor_set()).unwrap();
    println!("cargo:rerun-if-changed=proto");
    tauri_build::build();
}
