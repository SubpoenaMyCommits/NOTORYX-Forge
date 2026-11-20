//! Field descriptions for the editor, taken from the Meshtastic protobufs
//! themselves (types, enum choices and the `field_metadata` labels, units and
//! limits), so every setting the firmware has can be shown and edited.

use std::collections::BTreeMap;

use prost_reflect::{Cardinality, FieldDescriptor, Kind, MessageDescriptor, Value as PValue};
use serde::Serialize;

use crate::proto::{desc, pool};

#[derive(Debug, Clone, Serialize, Default)]
pub struct Field {
    pub name: String,
    pub kind: String,
    pub repeated: bool,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub options: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unit: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub min: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max: Option<f64>,
    pub sensitive: bool,
    pub deprecated: bool,
    pub diy_only: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct Schema {
    /// "config.lora" -> message name; "module_config.mqtt" -> ...; plus "owner", "channel".
    pub sections: BTreeMap<String, String>,
    /// message name -> fields
    pub messages: BTreeMap<String, Vec<Field>>,
}

fn meta(f: &FieldDescriptor, out: &mut Field) {
    let Some(ext) = pool().get_extension_by_name("meshtastic.field_metadata") else { return };
    let opts = f.options();
    if !opts.has_extension(&ext) {
        return;
    }
    let PValue::Message(m) = opts.get_extension(&ext).into_owned() else { return };
    let s = |k: &str| match m.get_field_by_name(k).map(|v| v.into_owned()) {
        Some(PValue::String(s)) if !s.is_empty() => Some(s),
        _ => None,
    };
    let b = |k: &str| matches!(m.get_field_by_name(k).map(|v| v.into_owned()), Some(PValue::Bool(true)));
    let d = |k: &str| {
        let fd = prost_reflect::ReflectMessage::descriptor(&m).get_field_by_name(k)?;
        if !m.has_field(&fd) {
            return None;
        }
        match m.get_field(&fd).into_owned() {
            PValue::F64(v) => Some(v),
            _ => None,
        }
    };
    out.label = s("label");
    out.description = s("description");
    out.unit = s("unit");
    out.min = d("min_value");
    out.max = d("max_value");
    out.sensitive = b("sensitive");
    out.deprecated = b("deprecated") || s("deprecated_since").is_some();
    out.diy_only = b("diy_only");
}

fn describe(md: &MessageDescriptor, messages: &mut BTreeMap<String, Vec<Field>>) {
    let key = md.full_name().trim_start_matches("meshtastic.").to_string();
    if messages.contains_key(&key) {
        return;
    }
    messages.insert(key.clone(), Vec::new());
    let mut fields = Vec::new();
    for f in md.fields() {
        let mut fd = Field { name: f.name().into(), repeated: f.cardinality() == Cardinality::Repeated && !f.is_map(), ..Default::default() };
        fd.kind = match f.kind() {
            Kind::Bool => "bool".into(),
            Kind::String => "string".into(),
            Kind::Bytes => "bytes".into(),
            Kind::Float | Kind::Double => "float".into(),
            Kind::Int64 | Kind::Uint64 | Kind::Sint64 | Kind::Fixed64 | Kind::Sfixed64 => "int64".into(),
            Kind::Enum(e) => {
                fd.options = e.values().map(|v| v.name().to_string()).collect();
                "enum".into()
            }
            Kind::Message(m) => {
                fd.message = Some(m.full_name().trim_start_matches("meshtastic.").to_string());
                describe(&m, messages);
                "message".into()
            }
            _ => "int".into(),
        };
        meta(&f, &mut fd);
        fields.push(fd);
    }
    messages.insert(key, fields);
}

pub fn build() -> Schema {
    let mut sections = BTreeMap::new();
    let mut messages = BTreeMap::new();
    for (prefix, wrapper) in [("config", "Config"), ("module_config", "ModuleConfig")] {
        for f in desc(wrapper).fields() {
            if let Kind::Message(m) = f.kind() {
                sections.insert(format!("{prefix}.{}", f.name()), m.full_name().trim_start_matches("meshtastic.").to_string());
                describe(&m, &mut messages);
            }
        }
    }
    for (key, name) in [("owner", "User"), ("channel", "Channel")] {
        sections.insert(key.into(), name.into());
        describe(&desc(name), &mut messages);
    }
    Schema { sections, messages }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lora_section_has_enum_choices_and_labels() {
        let s = build();
        let lora = &s.messages[&s.sections["config.lora"]];
        let region = lora.iter().find(|f| f.name == "region").unwrap();
        assert_eq!(region.kind, "enum");
        assert!(region.options.contains(&"US".to_string()));
        assert!(s.messages.values().flatten().any(|f| f.label.is_some()), "field_metadata labels are read");
        assert!(s.sections.contains_key("module_config.mqtt"));
    }
}
