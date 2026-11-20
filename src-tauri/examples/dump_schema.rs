//! Writes the editor schema for the browser demo: `cargo run --example dump_schema > ../src/demo/schema.json`
fn main() {
    println!("{}", serde_json::to_string(&forge_lib::schema::build()).unwrap());
}
