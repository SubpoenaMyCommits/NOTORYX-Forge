// Copy one radio's settings onto another open radio, from the bench card.
import { useState } from "react";

export function CopyToRadio({ system, others, onCopy }: {
  system: "meshtastic" | "meshcore";
  others: { id: string; name: string }[];
  onCopy: (targetId: string, wifi: boolean) => void;
}) {
  const [to, setTo] = useState("");
  const [wifi, setWifi] = useState(false);
  if (!others.length) return null;
  return (
    <details className="copyto">
      <summary>Copy these settings to another radio</summary>
      <p className="sub" style={{ margin: "6px 0" }}>
        Radio settings{system === "meshtastic" ? ", modules" : ""} and channels with their keys. The other radio keeps its own name{system === "meshtastic" ? ", device keys, Wi-Fi and Bluetooth pairing" : ", info, location and PIN"}. You review every change before anything is written.
      </p>
      <div className="row" style={{ marginTop: 0 }}>
        <select aria-label="Radio to copy to" value={to} onChange={(e) => setTo(e.target.value)} style={{ flex: 1, minWidth: 0 }}>
          <option value="">Choose a radio…</option>
          {others.map((o) => <option key={o.id} value={o.id}>{o.name} · {o.id}</option>)}
        </select>
        <button className="btn small" disabled={!to} onClick={() => onCopy(to, wifi)}>Copy</button>
      </div>
      {system === "meshtastic" && <label className="tick" style={{ marginTop: 6 }}><input type="checkbox" checked={wifi} onChange={(e) => setWifi(e.target.checked)} /> Include the Wi-Fi network and password</label>}
    </details>
  );
}
