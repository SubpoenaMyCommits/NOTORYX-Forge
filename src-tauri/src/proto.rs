//! Meshtastic protobufs, used dynamically.
//!
//! Forge never compiles the Meshtastic messages into fixed Rust structs. It loads
//! the descriptor set built by `build.rs` and works with `DynamicMessage`, which
//! keeps fields it does not know about. That is what lets a newer radio firmware
//! survive a read -> edit -> write round trip without losing settings.

use std::sync::LazyLock;

use anyhow::{anyhow, Context, Result};
use prost::Message;
use prost_reflect::{ReflectMessage, 
    DescriptorPool, DeserializeOptions, DynamicMessage, MessageDescriptor, SerializeOptions,
    Value as PValue,
};
use serde_json::Value;

static POOL: LazyLock<DescriptorPool> = LazyLock::new(|| {
    DescriptorPool::decode(include_bytes!(concat!(env!("OUT_DIR"), "/meshtastic.bin")).as_ref())
        .expect("Meshtastic descriptor set")
});

pub fn pool() -> &'static DescriptorPool {
    &POOL
}

pub fn desc(name: &str) -> MessageDescriptor {
    let full = if name.starts_with("meshtastic.") || name.starts_with("google.") { name.to_string() } else { format!("meshtastic.{name}") };
    POOL.get_message_by_name(&full).unwrap_or_else(|| panic!("unknown message {full}"))
}

pub fn new(name: &str) -> DynamicMessage {
    DynamicMessage::new(desc(name))
}

pub fn decode(name: &str, bytes: &[u8]) -> Result<DynamicMessage> {
    DynamicMessage::decode(desc(name), bytes).with_context(|| format!("decode {name}"))
}

/// JSON the UI edits: proto field names, every field present, enums by name,
/// bytes as base64, 64-bit numbers as strings.
pub fn to_json(msg: &DynamicMessage) -> Value {
    let opts = SerializeOptions::new()
        .use_proto_field_name(true)
        .skip_default_fields(false)
        .stringify_64_bit_integers(true);
    let mut ser = serde_json::Serializer::new(Vec::new());
    msg.serialize_with_options(&mut ser, &opts).expect("serialize message");
    serde_json::from_slice(&ser.into_inner()).expect("valid json")
}

pub fn from_json(d: &MessageDescriptor, v: &Value) -> Result<DynamicMessage> {
    let opts = DeserializeOptions::new().deny_unknown_fields(false);
    DynamicMessage::deserialize_with_options(d.clone(), v.clone(), &opts)
        .map_err(|e| anyhow!("{} has a value Forge can't use: {e}", d.name()))
}

/// Bytes holding only the fields of `original` that these protobufs don't know.
fn unknown_only(original: &DynamicMessage) -> Vec<u8> {
    let mut m = original.clone();
    for f in original.descriptor().fields() {
        m.clear_field(&f);
    }
    m.encode_to_vec()
}

/// Turn edited JSON back into a message, carrying over any fields of the
/// original message that Forge doesn't know about. Protobuf merges concatenated
/// encodings, so appending the unknown-only bytes restores them.
pub fn rebuild(original: &DynamicMessage, edited: &Value) -> Result<DynamicMessage> {
    let d = original.descriptor();
    let mut known = from_json(&d, edited)?.encode_to_vec();
    known.extend(unknown_only(original));
    DynamicMessage::decode(d, known.as_slice()).context("rebuild message")
}

/// The single field set inside a message's oneof (for example which section a
/// `Config` carries). Returns (field name, inner message).
pub fn oneof_inner(msg: &DynamicMessage) -> Option<(String, DynamicMessage)> {
    for f in msg.descriptor().fields() {
        if f.containing_oneof().is_some() && msg.has_field(&f) {
            if let PValue::Message(m) = msg.get_field(&f).into_owned() {
                return Some((f.name().to_string(), m));
            }
        }
    }
    None
}

pub fn set_msg(parent: &mut DynamicMessage, field: &str, child: DynamicMessage) -> Result<()> {
    parent
        .try_set_field_by_name(field, PValue::Message(child))
        .map_err(|e| anyhow!("set {field}: {e}"))
}

pub fn get_u32(msg: &DynamicMessage, field: &str) -> Option<u32> {
    match msg.get_field_by_name(field)?.into_owned() {
        PValue::U32(v) => Some(v),
        PValue::I32(v) => Some(v as u32),
        PValue::EnumNumber(v) => Some(v as u32),
        _ => None,
    }
}

pub fn get_msg(msg: &DynamicMessage, field: &str) -> Option<DynamicMessage> {
    let f = msg.descriptor().get_field_by_name(field)?;
    if !msg.has_field(&f) {
        return None;
    }
    match msg.get_field(&f).into_owned() {
        PValue::Message(m) => Some(m),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unknown_fields_survive_an_edit() {
        // A LoRa section with a field number these protobufs don't define (999).
        let mut lora = new("Config.LoRaConfig");
        lora.set_field_by_name("hop_limit", PValue::U32(7));
        let mut bytes = lora.encode_to_vec();
        bytes.extend([0xb8, 0x3e, 0x2a]); // field 999, varint 42
        let original = decode("Config.LoRaConfig", &bytes).unwrap();

        let mut edited = to_json(&original);
        edited["hop_limit"] = 3.into();
        let rebuilt = rebuild(&original, &edited).unwrap();

        assert_eq!(get_u32(&rebuilt, "hop_limit"), Some(3));
        let out = rebuilt.encode_to_vec();
        assert!(out.windows(3).any(|w| w == [0xb8, 0x3e, 0x2a]), "unknown field kept");
    }

    #[test]
    fn json_uses_proto_names_and_enum_names() {
        let mut lora = new("Config.LoRaConfig");
        lora.set_field_by_name("region", PValue::EnumNumber(1));
        let j = to_json(&lora);
        assert_eq!(j["region"], "US");
        assert!(j.get("hop_limit").is_some());
    }
}
