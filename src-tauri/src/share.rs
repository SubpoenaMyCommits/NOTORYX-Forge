//! Channel share links: the `https://meshtastic.org/e/#...` links (and QR codes)
//! that phone apps scan to join channels. The part after `#` is a `ChannelSet`
//! protobuf (channel settings plus the LoRa settings), base64url without padding.

use anyhow::{anyhow, bail, Result};
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use base64::Engine;
use prost::Message;
use serde_json::{json, Value};

use crate::proto;

const PREFIX: &str = "https://meshtastic.org/e/";

/// A share link for `channels` (as read: index, role, settings), in slot order
/// with disabled slots left out. With `lora`, the link also sets the radio
/// settings (region, preset) when it's opened, so the radios can hear each other.
pub fn channel_url(channels: &[Value], lora: Option<&Value>) -> Result<String> {
    let mut used: Vec<&Value> = channels
        .iter()
        .filter(|c| c.get("role").and_then(Value::as_str) != Some("DISABLED"))
        .collect();
    used.sort_by_key(|c| c.get("index").and_then(Value::as_u64).unwrap_or(0));
    if used.is_empty() {
        bail!("This radio has no channels in use to share");
    }
    let settings: Vec<Value> = used.iter().map(|c| c.get("settings").cloned().unwrap_or_else(|| json!({}))).collect();
    let mut set = json!({ "settings": settings });
    if let Some(l) = lora {
        set["lora_config"] = l.clone();
    }
    let msg = proto::from_json(&proto::desc("ChannelSet"), &set)?;
    Ok(format!("{PREFIX}#{}", URL_SAFE_NO_PAD.encode(msg.encode_to_vec())))
}

/// What a share link holds: the channel settings in order (the first is the
/// primary channel) and, when present, the LoRa settings.
pub fn parse_channel_url(text: &str) -> Result<Value> {
    let t = text.trim();
    let frag = t.rsplit_once('#').map(|(_, f)| f).unwrap_or(t);
    // Some apps add "?add=true" before the fragment; others put options after it.
    let frag = frag.split(['?', '&']).next().unwrap_or("").trim();
    if frag.is_empty() {
        bail!("That isn't a channel link. It should look like https://meshtastic.org/e/#...");
    }
    let bytes = URL_SAFE_NO_PAD
        .decode(frag.trim_end_matches('='))
        .or_else(|_| STANDARD.decode(frag))
        .map_err(|_| anyhow!("That channel link is damaged: the code after # isn't valid"))?;
    let msg = proto::decode("ChannelSet", &bytes).map_err(|_| anyhow!("That channel link is damaged: it doesn't hold channel settings"))?;
    let v = proto::to_json(&msg);
    let n = v.get("settings").and_then(Value::as_array).map_or(0, Vec::len);
    if n == 0 {
        bail!("That channel link doesn't hold any channels");
    }
    if n > 8 {
        bail!("That link holds {n} channels; a radio has 8 slots");
    }
    Ok(v)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ch(index: u64, role: &str, name: &str, psk: &str) -> Value {
        json!({ "index": index, "role": role, "settings": { "name": name, "psk": psk, "module_settings": { "position_precision": 13 } } })
    }

    #[test]
    fn a_link_round_trips_channels_and_radio_settings() {
        let key = STANDARD.encode([7u8; 32]);
        let chans = vec![ch(1, "SECONDARY", "Team", &key), ch(0, "PRIMARY", "", "AQ=="), ch(2, "DISABLED", "Old", "AQ==")];
        let lora = json!({ "region": "US", "modem_preset": "LONG_FAST", "use_preset": true, "hop_limit": 3, "tx_enabled": true });
        let url = channel_url(&chans, Some(&lora)).unwrap();
        assert!(url.starts_with("https://meshtastic.org/e/#"));
        assert!(!url.contains('='));
        let back = parse_channel_url(&url).unwrap();
        let s = back["settings"].as_array().unwrap();
        assert_eq!(s.len(), 2, "disabled slot left out");
        assert_eq!(s[0]["psk"], "AQ==", "primary first");
        assert_eq!(s[1]["name"], "Team");
        assert_eq!(s[1]["psk"], key);
        assert_eq!(back["lora_config"]["region"], "US");
        assert_eq!(back["lora_config"]["modem_preset"], "LONG_FAST");
        // Also accepted: the code alone, and links with ?add=true.
        let frag = url.rsplit_once('#').unwrap().1;
        assert!(parse_channel_url(frag).is_ok());
        assert!(parse_channel_url(&format!("https://meshtastic.org/e/?add=true#{frag}")).is_ok());
    }

    #[test]
    fn hand_encoded_link_decodes() {
        // Hand-encoded: the default key, a preset, hop limit 3, transmit on.
        // 0a03 1201 01 | 1206 0801 4003 4801
        let v = parse_channel_url("https://meshtastic.org/e/#CgMSAQESBggBQANIAQ").unwrap();
        assert_eq!(v["settings"][0]["psk"], "AQ==");
        assert_eq!(v["lora_config"]["use_preset"], true);
        assert_eq!(v["lora_config"]["hop_limit"], 3);
        assert_eq!(v["lora_config"]["tx_enabled"], true);
    }

    #[test]
    fn bad_links_say_why() {
        assert!(parse_channel_url("").is_err());
        assert!(parse_channel_url("https://meshtastic.org/e/#!!!").is_err());
        assert!(channel_url(&[ch(0, "DISABLED", "", "")], None).is_err());
    }
}
