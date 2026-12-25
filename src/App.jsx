import { useState, useEffect, useRef, useMemo } from "react";
import { createPortal } from "react-dom";
import { Routes, Route, useNavigate, useLocation } from "react-router-dom";
import * as db from "./db.js";
import { isOfflineEnabled, setOfflineEnabled, setupOffline, teardownOffline, getStorageUsage } from "./offlineDb.js";
import { resolveCountry, flagUrl, COUNTRY_LIST, ALL_COUNTRIES } from "./countries.js";
import { APP_VERSION } from "./version.js";
import { compareColorHexWith, colorValueOf, DEFAULT_SORT_SCOPE, START_HUE_PRESETS, startHueOf, hueStartFromStartHue } from "./colorSort.js";
import { COLOR_METHODS, computeColorFromPixels, getActiveColorMethodId, getColorMethod, setActiveColorMethodId, tallyConfigs, configKey, configLabel } from "./colorMethods.js";

// ─── COUNTRY CODE LOOKUP ──────────────────────────────────────────────────────


const _PH = "c29kYWNhbjEyMw==";
const _TP = "dGVzdGVyLWNhbnZhdWx0"; // tester (read-only + voting) password
const _TT = "aW5rV0ZEU01TRGxISjY5YjBvcXVvalBD"; // share-link token: ?tester=<token> signs the viewer in as a tester
function checkTesterToken(token) { try { return atob(_TT) === token; } catch { return false; } }
function checkPw(pw) { try { if (atob(_PH) === pw) return "admin"; if (atob(_TP) === pw) return "tester"; } catch { /* fall through */ } return null; }

// Human-readable byte size for the offline backup indicator. null/undefined
// means "unknown" (StorageManager API unsupported), shown as an em dash
// rather than a misleading 0.
function formatBytes(bytes) {
  if (bytes === null || bytes === undefined) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// Shared online/offline tracker. SyncStatus and OfflineBadge each used to run
// their own independent navigator.onLine state + online/offline listener
// pair — same logic, two copies. Both now just call this hook.
function useOnlineStatus() {
  const [online, setOnline] = useState(() => (typeof navigator === "undefined" ? true : navigator.onLine));
  useEffect(() => {
    const goOnline = () => setOnline(true);
    const goOffline = () => setOnline(false);
    window.addEventListener("online", goOnline);
    window.addEventListener("offline", goOffline);
    return () => {
      window.removeEventListener("online", goOnline);
      window.removeEventListener("offline", goOffline);
    };
  }, []);
  return online;
}

// "Last synced" indicator + manual "Sync now" button. Self-contained: reads
// its own timestamp from IndexedDB (via db.getLastSyncTime) and calls
// db.forceSync() directly, so it doesn't touch any other component's state.
// On success it reloads the page so the freshly-synced data actually shows
// up in whichever view is open (simplest way to guarantee correctness
// without restructuring how each page loads its own data).
// Offline mode toggle — OFF by default so it doesn't use any storage on
// other people's devices. Turning it on registers the service worker and
// starts caching; turning it off unregisters everything and wipes the
// cache/IndexedDB so it doesn't linger. Wraps SyncStatus, which only
// renders (and only makes sense) while offline mode is on.
function OfflineSettings({ cz }) {
  const [enabled, setEnabled] = useState(() => isOfflineEnabled());
  const [busy, setBusy] = useState(false);

  const toggle = async () => {
    setBusy(true);
    const next = !enabled;
    setOfflineEnabled(next);
    if (next) {
      setupOffline();
    } else {
      await teardownOffline();
    }
    setEnabled(next);
    setTimeout(() => window.location.reload(), 300);
  };

  return (
    <div style={{ padding: "10px 4px" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
        <div>
          <div style={{ fontFamily: "'Oswald',sans-serif", fontSize: 12, color: "#FFE8D0", fontWeight: 700, letterSpacing: "0.05em" }}>
            {cz ? "REŽIM OFFLINE" : "OFFLINE MODE"}
          </div>
          <div style={{ fontFamily: "'Oswald',sans-serif", fontSize: 10, color: "#FFD0C099", marginTop: 2 }}>
            {cz ? "Uloží sbírku do telefonu pro prohlížení bez připojení" : "Saves your collection on this device for offline browsing"}
          </div>
        </div>
        <button
          onClick={toggle}
          disabled={busy}
          aria-label="toggle offline mode"
          style={{ flexShrink: 0, width: 50, height: 28, borderRadius: 999, border: "2px solid #FFD0C055", background: enabled ? "#C8102E" : "transparent", position: "relative", cursor: busy ? "default" : "pointer", opacity: busy ? 0.6 : 1, padding: 0 }}
        >
          <span style={{ position: "absolute", top: 2, left: enabled ? 24 : 2, width: 20, height: 20, borderRadius: "50%", background: "#FFE8D0", transition: "left 0.15s" }} />
        </button>
      </div>
      {enabled && (
        <div style={{ marginTop: 4 }}>
          <SyncStatus cz={cz} />
        </div>
      )}
    </div>
  );
}

function SyncStatus({ cz }) {
  const [lastSync, setLastSync] = useState(null);
  const [syncing, setSyncing] = useState(false);
  const [status, setStatus] = useState(null); // null | "ok" | "error" | "offline"
  const online = useOnlineStatus();
  const [storageUsage, setStorageUsage] = useState(null); // bytes used by the offline backup, or null if unknown

  const refreshStorage = () => {
    getStorageUsage().then(est => setStorageUsage(est ? est.usage : null)).catch(() => setStorageUsage(null));
  };

  useEffect(() => {
    db.getLastSyncTime().then(ts => { if (ts) setLastSync(ts); }).catch(() => {});
    refreshStorage();
  }, []);

  const timeAgo = (ts) => {
    if (!ts) return cz ? "nikdy" : "never";
    const s = Math.floor((Date.now() - ts) / 1000);
    if (s < 60) return cz ? "právě teď" : "just now";
    const m = Math.floor(s / 60);
    if (m < 60) return cz ? `před ${m} min` : `${m}m ago`;
    const h = Math.floor(m / 60);
    if (h < 24) return cz ? `před ${h} h` : `${h}h ago`;
    const d = Math.floor(h / 24);
    return cz ? `před ${d} dny` : `${d}d ago`;
  };

  const handleSync = async () => {
    if (!online) { setStatus("offline"); return; }
    setSyncing(true);
    setStatus(null);
    try {
      const ts = await db.forceSync();
      setLastSync(ts);
      setStatus("ok");
      refreshStorage();
      setTimeout(() => window.location.reload(), 700);
    } catch {
      setStatus("error");
      setSyncing(false);
    }
  };

  return (
    <div>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, padding: "8px 4px 2px" }}>
        <span style={{ display: "flex", alignItems: "center", gap: 7, fontFamily: "'Oswald',sans-serif", fontSize: 11, fontWeight: 700, letterSpacing: "0.05em", color: online ? "#B8E8CC" : "#FFB0A0" }}>
          <span style={{ width: 8, height: 8, borderRadius: "50%", background: online ? "#4CAF7D" : "#C8102E", flexShrink: 0 }} />
          {online ? (cz ? "ONLINE — ŽIVÁ VERZE" : "ONLINE — LIVE VERSION") : (cz ? "OFFLINE — POUŽITA ZÁLOHA" : "OFFLINE — USING BACKUP")}
        </span>
        <span style={{ fontFamily: "'Oswald',sans-serif", fontSize: 10, color: "#FFD0C099", letterSpacing: "0.03em" }}>
          {cz ? "Záloha: " : "Backup: "}{formatBytes(storageUsage)}
        </span>
      </div>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, padding: "8px 4px" }}>
        <span style={{ fontFamily: "'Oswald',sans-serif", fontSize: 11, color: "#FFD0C0", letterSpacing: "0.05em" }}>
          {cz ? "SYNCHRONIZOVÁNO: " : "SYNCED: "}{timeAgo(lastSync)}
          {status === "error" && <span style={{ color: "#FFB0A0", marginLeft: 6 }}>{cz ? "chyba" : "failed"}</span>}
          {status === "offline" && <span style={{ color: "#FFB0A0", marginLeft: 6 }}>{cz ? "offline" : "offline"}</span>}
        </span>
        <button onClick={handleSync} disabled={syncing} style={{ background: "transparent", border: "2px solid #FFD0C055", borderRadius: 8, padding: "6px 10px", color: "#FFE8D0", fontFamily: "'Oswald',sans-serif", fontSize: 11, fontWeight: 700, cursor: syncing ? "default" : "pointer", letterSpacing: "0.05em", opacity: syncing ? 0.6 : 1 }}>
          {syncing ? (cz ? "SYNCHRONIZUJI…" : "SYNCING…") : status === "ok" ? "✅" : (cz ? "🔄 SYNC" : "🔄 SYNC NOW")}
        </button>
      </div>
    </div>
  );
}

// Small fixed-position pill that shows up only when the browser is offline,
// so it's obvious the data on screen is from local cache. Self-contained —
// doesn't read or write any app state, so it can't affect anything else.
function OfflineBadge({ cz }) {
  const online = useOnlineStatus();
  if (!isOfflineEnabled() || online) return null;
  return (
    <div style={{ position: "fixed", bottom: 14, left: "50%", transform: "translateX(-50%)", zIndex: 999, background: "#2A0A0A", color: "#FFE8D0", fontFamily: "'Oswald',sans-serif", fontSize: 11, letterSpacing: "0.08em", padding: "8px 16px", borderRadius: 999, boxShadow: "0 4px 16px #00000055", display: "flex", alignItems: "center", gap: 8 }}>
      <span style={{ width: 8, height: 8, borderRadius: "50%", background: "#C8102E" }} />
      {cz ? "OFFLINE — ZOBRAZENA ULOŽENÁ DATA" : "OFFLINE — SHOWING SAVED DATA"}
    </div>
  );
}

function FlagImg({ iso2, name }) {
  if (!iso2) return null;
  return <img src={flagUrl(iso2)} alt={name} title={name} style={{ width: 20, height: 15, borderRadius: 2, verticalAlign: "middle", marginRight: 5, flexShrink: 0, boxShadow: "0 1px 3px #00000033" }} />;
}

function CountryInput({ value, onChange, T, placeholder = "cze, ger, fra…" }) {
  const [input, setInput] = useState("");
  const [suggestions, setSuggestions] = useState([]);
  const [focused, setFocused] = useState(false);
  const ref = useRef();

  const getSuggestions = (q) => {
    if (!q.trim()) return setSuggestions([]);
    const low = q.toLowerCase();
    setSuggestions(
      COUNTRY_LIST.filter(c =>
        c.name.toLowerCase().startsWith(low) ||
        Object.keys(ALL_COUNTRIES).some(k => k.startsWith(low.slice(0,3)) && ALL_COUNTRIES[k][1] === c.name)
      ).slice(0, 6)
    );
  };

  const add = (nameOrRaw) => {
    const rc = resolveCountry(nameOrRaw);
    const name = rc?.name || nameOrRaw.trim();
    if (name && !value.includes(name)) onChange([...value, name]);
    setInput(""); setSuggestions([]);
  };

  return (
    <div style={{ position: "relative" }}>
      <div style={{ display: "flex", gap: 7, marginBottom: 6 }}>
        <input ref={ref} value={input}
          onChange={e => { setInput(e.target.value); getSuggestions(e.target.value); }}
          onKeyDown={e => { if (e.key === "Enter" || e.key === ",") { e.preventDefault(); if (input.trim()) add(input); } if (e.key === "Escape") setSuggestions([]); }}
          onFocus={() => setFocused(true)}
          onBlur={() => setTimeout(() => setSuggestions([]), 150)}
          placeholder={placeholder}
          style={{ flex: 1, padding: "10px 13px", background: T.bgInput, border: `2px solid ${T.border}`, borderRadius: 9, color: T.text, fontFamily: "Georgia,serif", fontSize: 13 }}
        />
        <button onClick={() => { if (input.trim()) add(input); }} style={{ background: "#C8102E", border: "none", borderRadius: 9, padding: "0 16px", color: "#fff", cursor: "pointer", fontSize: 20, fontWeight: 700 }}>+</button>
      </div>
      {/* Autocomplete dropdown */}
      {suggestions.length > 0 && (
        <div style={{ position: "absolute", top: "100%", left: 0, right: 46, background: T.bgCard, border: `2px solid ${T.border}`, borderRadius: 10, zIndex: 50, overflow: "hidden", boxShadow: "0 8px 24px #00000044" }}>
          {suggestions.map(c => (
            <div key={c.name} onMouseDown={() => add(c.name)}
              style={{ display: "flex", alignItems: "center", gap: 10, padding: "9px 12px", cursor: "pointer", borderBottom: `1px solid ${T.border}`, transition: "background 0.1s" }}
              onMouseEnter={e => e.currentTarget.style.background = "#C8102E22"}
              onMouseLeave={e => e.currentTarget.style.background = "transparent"}>
              <FlagImg iso2={c.iso2} name={c.name} />
              <span style={{ fontFamily: "Georgia,serif", fontSize: 13, color: T.text }}>{c.name}</span>
            </div>
          ))}
        </div>
      )}
      {/* Selected countries */}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 5, minHeight: 24 }}>
        {value.map(c => {
          const rc = resolveCountry(c);
          return (
            <span key={c} style={{ padding: "3px 10px", borderRadius: "999px", fontSize: 11, fontFamily: "Georgia,serif", background: T.bgCard, color: T.text, border: `1.5px solid ${T.border}`, display: "inline-flex", alignItems: "center", gap: 4 }}>
              {rc?.iso2 && <FlagImg iso2={rc.iso2} name={rc.name} />}
              {rc?.name || c}
              <span onClick={() => onChange(value.filter(x => x !== c))} style={{ cursor: "pointer", opacity: 0.6, fontWeight: 900, fontSize: 13 }}>×</span>
            </span>
          );
        })}
      </div>
    </div>
  );
}


const SAMPLE_CANS = [
  { id: "1", name: "Coca-Cola Classic", image: null, tags: ["coca-cola", "330ml", "cola", "classic"], addedAt: Date.now() - 86400000 * 10 },
  { id: "2", name: "Fanta Orange", image: null, tags: ["fanta", "330ml", "orange", "citrus"], addedAt: Date.now() - 86400000 * 7 },
  { id: "3", name: "Sprite Zero", image: null, tags: ["sprite", "330ml", "zero-sugar", "lemon-lime"], addedAt: Date.now() - 86400000 * 5 },
  { id: "4", name: "Pepsi Max", image: null, tags: ["pepsi", "500ml", "cola", "zero-sugar"], addedAt: Date.now() - 86400000 * 3 },
  { id: "5", name: "Fanta Grape", image: null, tags: ["fanta", "330ml", "grape", "limited"], addedAt: Date.now() - 86400000 * 1 },
];

const SAMPLE_WISHLIST = [
  { id: "w1", name: "Coca-Cola Starlight", image: null, tags: ["coca-cola", "limited", "space-edition"], note: "Limited 2022 edition", addedAt: Date.now() - 86400000 * 2 },
  { id: "w2", name: "Fanta Mystery", image: null, tags: ["fanta", "mystery", "limited"], note: "Need to find this one!", addedAt: Date.now() - 86400000 },
];

const BRAND_COLORS = {
  "coca-cola": "#C8102E", fanta: "#FF6B00", sprite: "#00843D",
  pepsi: "#004B93", "7up": "#00A651", "mountain-dew": "#97D700",
  "dr-pepper": "#7B1818", "red-bull": "#C8A900", default: "#C8102E",
};

// Custom tag colors — merged with BRAND_COLORS, stored in localStorage
function loadCustomColors() {
  try { return JSON.parse(localStorage.getItem("cv_tag_colors") || "{}"); } catch { return {}; }
}
function saveCustomColors(colors) {
  localStorage.setItem("cv_tag_colors", JSON.stringify(colors));
}

// Cans carrying this tag are owned but not emptied yet (no hi-q photo): they're
// shown in their own section under the Collection instead of in the main grid.
const SHELF_TAG = "full";

// Tag roles: "brand" | "size" | null — stored in localStorage
function loadTagRoles() {
  try { return JSON.parse(localStorage.getItem("cv_tag_roles") || "{}"); } catch { return {}; }
}
function saveTagRoles(roles) {
  localStorage.setItem("cv_tag_roles", JSON.stringify(roles));
}

// Duplicate-group dismissals ("not a duplicate") — stored in localStorage as
// an array of group keys (sorted can IDs joined with "|"), so a group stays
// dismissed across sessions on this device until one of its cans is deleted
// (which naturally drops the group from future scans anyway).
function loadDismissedDupes() {
  try { return JSON.parse(localStorage.getItem("cv_dismissed_dupes") || "[]"); } catch { return []; }
}
function saveDismissedDupes(keys) {
  localStorage.setItem("cv_dismissed_dupes", JSON.stringify(keys));
}

// Date display format: dd/mm/yyyy everywhere a date is shown to the user.
// (Native <input type="date"> pickers are unaffected — those follow browser/OS locale.)
function fmtDate(ts) {
  const d = new Date(ts);
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const yyyy = d.getFullYear();
  return `${dd}/${mm}/${yyyy}`;
}
// Short form without year, for tight spaces like tile-card rows (e.g. "20/06")
function fmtDateShort(ts) {
  const d = new Date(ts);
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  return `${dd}/${mm}`;
}

// A brand tag must have a custom color assigned
function isBrandTag(tag, customColors) {
  return !!customColors[tag];
}

function getCanColor(tags = [], customColors = {}) {
  for (const tag of tags) {
    const key = tag.toLowerCase().replace(/\s/g, "-");
    if (customColors[key]) return customColors[key];
    if (BRAND_COLORS[key]) return BRAND_COLORS[key];
  }
  return BRAND_COLORS.default;
}

// Compress can photos to ~150KB (small grid thumbnails)
async function compressCanPhoto(file) {
  return new Promise(resolve => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      // Scale to max 900px — enough for grid display
      let { width, height } = img;
      const maxPx = 900;
      if (width > maxPx || height > maxPx) {
        const r = Math.min(maxPx / width, maxPx / height);
        width = Math.round(width * r); height = Math.round(height * r);
      }
      const canvas = document.createElement("canvas");
      canvas.width = width; canvas.height = height;
      const ctx2d = canvas.getContext("2d");
      ctx2d.fillStyle = "#ffffff";
      ctx2d.fillRect(0, 0, width, height);
      ctx2d.drawImage(img, 0, 0, width, height);
      const target = 150 * 1024; // 150 KB
      const tryQ = (q) => {
        canvas.toBlob(blob => {
          if (blob.size > target && q > 0.2) tryQ(Math.round((q - 0.05) * 100) / 100);
          else resolve(new File([blob], "can.jpg", { type: "image/jpeg" }));
        }, "image/jpeg", q);
      };
      tryQ(0.82);
    };
    img.onerror = () => resolve(file);
    img.src = url;
  });
}

// Compute the representative ("dominant") color of a can photo, ignoring the
// white/near-white border and transparent pixels. Returns "#rrggbb" or null.
// The algorithm is chosen by methodId (see colorMethods.js). By default it is
// the active method: "current" for everyone, or the admin's pick when signed in.
// Accepts a File/Blob or an already-loaded HTMLImageElement.
async function computeAvgColor(source, methodId = getActiveColorMethodId()) {
  const method = getColorMethod(methodId);
  const SAMPLE = method.sample; // downscale for speed — the colour doesn't need full resolution

  const fromImage = (img) => {
    try {
      const canvas = document.createElement("canvas");
      canvas.width = SAMPLE; canvas.height = SAMPLE;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0, SAMPLE, SAMPLE);
      const { data } = ctx.getImageData(0, 0, SAMPLE, SAMPLE);
      return computeColorFromPixels(data, method);
    } catch {
      return null; // e.g. canvas tainted by CORS
    }
  };

  // Already a loaded <img> — just sample it directly.
  if (source instanceof HTMLImageElement) return fromImage(source);

  // File/Blob — load it into an Image first.
  return new Promise(resolve => {
    const img = new Image();
    const url = URL.createObjectURL(source);
    img.onload = () => { URL.revokeObjectURL(url); resolve(fromImage(img)); };
    img.onerror = () => { URL.revokeObjectURL(url); resolve(null); };
    img.src = url;
  });
}

function blobToImage(blob) {
  return new Promise(resolve => {
    const img = new Image();
    const url = URL.createObjectURL(blob);
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); resolve(null); };
    img.src = url;
  });
}

// Compute every colour method for one photo in a single decode.
// Returns { methodId: "#rrggbb" | null } or null if the photo can't be loaded.
async function computeAllColorMethods(source) {
  const img = source instanceof HTMLImageElement ? source : await blobToImage(source);
  if (!img) return null;
  const out = {};
  for (const m of COLOR_METHODS) out[m.id] = await computeAvgColor(img, m.id);
  return out;
}

// Sample an image to estimate what % of its pixels are near-white
// (#ffffff-ish), AND find the bounding box of the non-white content —
// i.e. where a tight crop would actually land. Used to flag photos that
// were cropped too loosely, leaving too much white background in the shot,
// and to draw a "this is where it should be cropped" guide over the photo.
async function computeCropInfo(source) {
  const WHITE_THRESHOLD = 245; // r,g,b all >= this counts as "near-white"
  const ALPHA_THRESHOLD = 16;  // pixels with alpha below this are skipped (transparent)
  const SAMPLE = 80;           // downscale for speed — doesn't need full res

  const fromImage = (img) => {
    try {
      const canvas = document.createElement("canvas");
      canvas.width = SAMPLE; canvas.height = SAMPLE;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0, SAMPLE, SAMPLE);
      const { data } = ctx.getImageData(0, 0, SAMPLE, SAMPLE);
      let white = 0, opaque = 0;
      let minX = SAMPLE, minY = SAMPLE, maxX = -1, maxY = -1;
      for (let y = 0; y < SAMPLE; y++) {
        for (let x = 0; x < SAMPLE; x++) {
          const i = (y * SAMPLE + x) * 4;
          const pr = data[i], pg = data[i + 1], pb = data[i + 2], pa = data[i + 3];
          if (pa < ALPHA_THRESHOLD) continue; // transparent — doesn't count either way
          opaque++;
          const isWhite = pr >= WHITE_THRESHOLD && pg >= WHITE_THRESHOLD && pb >= WHITE_THRESHOLD;
          if (isWhite) { white++; continue; }
          // non-white, non-transparent — part of the actual can/content
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
      if (opaque === 0) return null;
      const ratio = white / opaque;
      // bbox as fractions (0-1) of width/height, or null if no content found
      const bbox = maxX >= minX && maxY >= minY
        ? { left: minX / SAMPLE, top: minY / SAMPLE, right: (maxX + 1) / SAMPLE, bottom: (maxY + 1) / SAMPLE }
        : null;
      return { ratio, bbox };
    } catch {
      return null; // e.g. canvas tainted by CORS
    }
  };

  if (source instanceof HTMLImageElement) return fromImage(source);
  return new Promise(resolve => {
    const img = new Image();
    const url = URL.createObjectURL(source);
    img.onload = () => { URL.revokeObjectURL(url); resolve(fromImage(img)); };
    img.onerror = () => { URL.revokeObjectURL(url); resolve(null); };
    img.src = url;
  });
}

// Load a remote image URL (e.g. a Vercel Blob URL) into an Image element with
// CORS enabled, so its pixels can be read by canvas. Used for backfilling
// avgColor on cans that already exist without it.
function loadImageCrossOrigin(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = (e) => reject(e);
    img.src = url;
  });
}

// Auto-crop a PNG to its non-transparent (opaque) bounding box.
// Returns a File (PNG, to preserve transparency) cropped to content, or the
// original file unchanged if it's not a PNG / has no transparency / fails.
async function autoCropToOpaqueBounds(file) {
  const isPng = file.type === "image/png" || /\.png$/i.test(file.name || "");
  if (!isPng) return file;
  return new Promise(resolve => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      try {
        const w = img.naturalWidth, h = img.naturalHeight;
        const canvas = document.createElement("canvas");
        canvas.width = w; canvas.height = h;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, w, h);
        const { data } = ctx.getImageData(0, 0, w, h);
        const ALPHA_THRESHOLD = 8; // pixels with alpha <= this count as transparent
        let minX = w, minY = h, maxX = -1, maxY = -1;
        for (let y = 0; y < h; y++) {
          const rowStart = y * w * 4;
          for (let x = 0; x < w; x++) {
            const a = data[rowStart + x * 4 + 3];
            if (a > ALPHA_THRESHOLD) {
              if (x < minX) minX = x;
              if (x > maxX) maxX = x;
              if (y < minY) minY = y;
              if (y > maxY) maxY = y;
            }
          }
        }
        if (maxX < minX || maxY < minY) { resolve(file); return; } // fully transparent — bail out
        if (minX === 0 && minY === 0 && maxX === w - 1 && maxY === h - 1) { resolve(file); return; } // already tight
        const cw = maxX - minX + 1, ch = maxY - minY + 1;
        const out = document.createElement("canvas");
        out.width = cw; out.height = ch;
        out.getContext("2d").drawImage(img, minX, minY, cw, ch, 0, 0, cw, ch);
        out.toBlob(blob => {
          if (!blob) { resolve(file); return; }
          resolve(new File([blob], file.name || "cropped.png", { type: "image/png" }));
        }, "image/png");
      } catch {
        resolve(file); // e.g. canvas tainted by CORS — fall back to original
      }
    };
    img.onerror = () => resolve(file);
    img.src = url;
  });
}

// When a photo is replaced with a new one, the old photo is no longer referenced
// anywhere, so delete it from Blob storage to avoid orphaned files piling up.
// Safe no-ops: no old image, old === new, or old image isn't a Blob URL (e.g. it
// was a local data: URL fallback from a failed upload — nothing to delete server-side).
function deleteOldBlobIfReplaced(oldUrl, newUrl) {
  if (!oldUrl || oldUrl === newUrl) return;
  if (!/^https?:\/\//.test(oldUrl)) return; // skip data: URLs / local fallbacks
  fetch("/api/delete", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-canvault-auth": atob(_PH) },
    body: JSON.stringify({ url: oldUrl }),
  }).catch(() => {}); // best-effort cleanup — never block or surface errors to the user
}

// Compress wall photos to just under 4MB Vercel limit, max quality
async function compressWallPhoto(file) {
  return new Promise(resolve => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      let { width, height } = img;
      const maxPx = 3840; // 4K max
      if (width > maxPx || height > maxPx) {
        const r = Math.min(maxPx / width, maxPx / height);
        width = Math.round(width * r); height = Math.round(height * r);
      }
      const canvas = document.createElement("canvas");
      canvas.width = width; canvas.height = height;
      canvas.getContext("2d").drawImage(img, 0, 0, width, height);
      const target = 2.2 * 1024 * 1024; // 2.2 MB — safe margin under Vercel's ~4.5MB serverless body limit
      const tryQ = (q) => {
        canvas.toBlob(blob => {
          if (blob.size > target && q > 0.4) tryQ(Math.round((q - 0.05) * 100) / 100);
          else resolve(new File([blob], "wall.jpg", { type: "image/jpeg" }));
        }, "image/jpeg", q);
      };
      tryQ(0.96); // start very high quality
    };
    img.onerror = () => resolve(file);
    img.src = url;
  });
}

// ─── CROP MODAL ──────────────────────────────────────────────────────────────

function CropModal({ src, onCrop, onCancel, T, quality = 0.97, targetKB = null, autoDetect = true }) {
  const imgRef = useRef();
  const [dragging, setDragging] = useState(false);
  const [box, setBox] = useState({ x: 0, y: 0, w: 1, h: 1 });
  const [sizeInfo, setSizeInfo] = useState({ px: "", kb: "…" });
  const [estimating, setEstimating] = useState(false);
  const [activeHandle, setActiveHandle] = useState(null); // which handle is being dragged
  const magCanvasRef = useRef();
  const startRef = useRef();
  const estimateTimer = useRef();

  // Draw magnifier showing the corner being dragged
  useEffect(() => {
    if (!activeHandle || activeHandle === "drag" || !magCanvasRef.current || !imgRef.current) return;
    const img = imgRef.current;
    const canvas = magCanvasRef.current;
    const ctx = canvas.getContext("2d");
    const MAG = 1; // no zoom — just shows what's under finger
    const SIZE = 100; // canvas size in px

    // Which corner/edge of the crop box to magnify
    const cx = activeHandle.includes("e") ? (box.x + box.w) : box.x;
    const cy = activeHandle.includes("s") ? (box.y + box.h) : box.y;

    // Source pixel coords on original image
    const sx = cx * img.naturalWidth;
    const sy = cy * img.naturalHeight;
    const srcSize = SIZE / MAG;

    ctx.clearRect(0, 0, SIZE, SIZE);
    ctx.save();
    // Circle clip
    ctx.beginPath();
    ctx.arc(SIZE / 2, SIZE / 2, SIZE / 2, 0, Math.PI * 2);
    ctx.clip();
    ctx.drawImage(img, sx - srcSize / 2, sy - srcSize / 2, srcSize, srcSize, 0, 0, SIZE, SIZE);
    ctx.restore();

    // Crosshair
    ctx.strokeStyle = "#C8102E";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(SIZE / 2, SIZE / 2 - 8); ctx.lineTo(SIZE / 2, SIZE / 2 + 8);
    ctx.moveTo(SIZE / 2 - 8, SIZE / 2); ctx.lineTo(SIZE / 2 + 8, SIZE / 2);
    ctx.stroke();

    // Border
    ctx.strokeStyle = "#C8102E";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(SIZE / 2, SIZE / 2, SIZE / 2 - 1.5, 0, Math.PI * 2);
    ctx.stroke();
  }, [activeHandle, box]);

  const getXY = (e, rect) => {
    const s = e.touches ? e.touches[0] : e;
    return { x: (s.clientX - rect.left) / rect.width, y: (s.clientY - rect.top) / rect.height };
  };

  const onDown = (e, mode) => {
    e.preventDefault(); e.stopPropagation();
    const rect = e.currentTarget.closest(".crop-area").getBoundingClientRect();
    startRef.current = { pt: getXY(e, rect), box: { ...box }, mode };
    if (mode === "drag") setDragging(true);
    setActiveHandle(mode);
  };

  const onUp = () => { setDragging(false); startRef.current = null; setActiveHandle(null); };

  // Live size estimation — debounced so it doesn't lag while dragging
  useEffect(() => {
    const img = imgRef.current;
    if (!img || !img.naturalWidth) return;
    const pw = Math.round(img.naturalWidth * box.w);
    const ph = Math.round(img.naturalHeight * box.h);
    setSizeInfo(s => ({ ...s, px: `${pw} × ${ph} px` }));
    setEstimating(true);
    clearTimeout(estimateTimer.current);
    estimateTimer.current = setTimeout(() => {
      const canvas = document.createElement("canvas");
      canvas.width = pw; canvas.height = ph;
      canvas.getContext("2d").drawImage(img,
        Math.round(img.naturalWidth * box.x), Math.round(img.naturalHeight * box.y),
        pw, ph, 0, 0, pw, ph);
      canvas.toBlob(blob => {
        setSizeInfo({ px: `${pw} × ${ph} px`, kb: `${(blob.size / 1024).toFixed(0)} KB` });
        setEstimating(false);
      }, "image/jpeg", quality);
    }, 300);
    return () => clearTimeout(estimateTimer.current);
  }, [box, quality]);

  const doCrop = () => {
    const img = imgRef.current;
    const cw = Math.round(img.naturalWidth * box.w);
    const ch = Math.round(img.naturalHeight * box.h);
    const canvas = document.createElement("canvas");
    canvas.width = cw; canvas.height = ch;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, cw, ch);
    ctx.drawImage(img,
      Math.round(img.naturalWidth * box.x), Math.round(img.naturalHeight * box.y),
      cw, ch, 0, 0, cw, ch);
    canvas.toBlob(blob => onCrop(new File([blob], "cropped.jpg", { type: "image/jpeg" })), "image/jpeg", quality);
  };

  // Handles: large invisible hitbox (44px) with small visible icon inside
  // Corner = square icon, edge = rectangle icon
  const handles = [
    { id: "nw", icon: "corner", style: { top: -22, left: -22, cursor: "nw-resize" } },
    { id: "ne", icon: "corner", style: { top: -22, right: -22, cursor: "ne-resize" } },
    { id: "sw", icon: "corner", style: { bottom: -22, left: -22, cursor: "sw-resize" } },
    { id: "se", icon: "corner", style: { bottom: -22, right: -22, cursor: "se-resize" } },
    { id: "n",  icon: "h-edge", style: { top: -22, left: "50%", transform: "translateX(-50%)", cursor: "n-resize" } },
    { id: "s",  icon: "h-edge", style: { bottom: -22, left: "50%", transform: "translateX(-50%)", cursor: "s-resize" } },
    { id: "w",  icon: "v-edge", style: { left: -22, top: "50%", transform: "translateY(-50%)", cursor: "w-resize" } },
    { id: "e",  icon: "v-edge", style: { right: -22, top: "50%", transform: "translateY(-50%)", cursor: "e-resize" } },
  ];

  const RATIOS = [
    { label: "Free",            w: null,  h: null },
    { label: "330ml",           w: 66,    h: 122  },  // standard 330ml (Coke, Fanta, Sprite...)
    { label: "330ml Sleek",     w: 57,    h: 156  },  // slim/sleek 330ml
    { label: "250ml",           w: 53,    h: 135  },  // Red Bull, slim 250ml
    { label: "500ml",           w: 66,    h: 168  },  // standard 500ml (Monster, large cans)
    { label: "500ml Sleek",     w: 57,    h: 190  },  // slim 500ml
    { label: "1:1 Square",      w: 1,     h: 1    },  // square
  ];
  const [ratio, setRatio] = useState(null);

  const applyRatio = (r) => {
    setRatio(r);
    if (!r.w) return;
    const img = imgRef.current;
    if (!img) return;
    const imgAspect = img.naturalWidth / img.naturalHeight;
    const targetAspect = r.w / r.h;
    let w, h;
    if (targetAspect > imgAspect) { w = 0.9; h = (w * img.naturalWidth / targetAspect) / img.naturalHeight; }
    else { h = 0.9; w = (h * img.naturalHeight * targetAspect) / img.naturalWidth; }
    const x = (1 - w) / 2, y = (1 - h) / 2;
    setBox({ x, y, w, h });
  };

  // Lock ratio while resizing — expands from center when ratio is locked
  const onMoveWithRatio = (e) => {
    if (!startRef.current) return;
    e.preventDefault();
    const rect = document.querySelector(".crop-area").getBoundingClientRect();
    const pt = getXY(e, rect);
    const dx = pt.x - startRef.current.pt.x;
    const dy = pt.y - startRef.current.pt.y;
    const ob = startRef.current.box;
    const { mode } = startRef.current;
    let nb = { ...ob };

    if (mode === "drag") {
      nb.x = Math.max(0, Math.min(1 - ob.w, ob.x + dx));
      nb.y = Math.max(0, Math.min(1 - ob.h, ob.y + dy));
    } else if (ratio?.w) {
      // Ratio locked: pick dominant drag axis, resize from center
      const img = imgRef.current;
      const scaledAspect = (ratio.w / ratio.h) / (img.naturalWidth / img.naturalHeight);
      const cx = ob.x + ob.w / 2;
      const cy = ob.y + ob.h / 2;
      // Use whichever axis the handle belongs to
      const usesH = mode.includes("e") || mode.includes("w");
      let newHalfW, newHalfH;
      if (usesH) {
        const sign = mode.includes("e") ? 1 : -1;
        newHalfW = Math.max(0.05, ob.w / 2 + sign * dx);
        newHalfH = newHalfW / scaledAspect;
      } else {
        const sign = mode.includes("s") ? 1 : -1;
        newHalfH = Math.max(0.05, ob.h / 2 + sign * dy);
        newHalfW = newHalfH * scaledAspect;
      }
      // For corner handles use diagonal average
      if (mode.length === 2) {
        const signX = mode.includes("e") ? 1 : -1;
        const signY = mode.includes("s") ? 1 : -1;
        newHalfW = Math.max(0.05, ob.w / 2 + signX * dx);
        newHalfH = newHalfW / scaledAspect;
        // Fallback to Y if X gives nothing
        if (Math.abs(dx) < Math.abs(dy)) {
          newHalfH = Math.max(0.05, ob.h / 2 + signY * dy);
          newHalfW = newHalfH * scaledAspect;
        }
      }
      nb.w = Math.min(newHalfW * 2, 1);
      nb.h = Math.min(newHalfH * 2, 1);
      nb.x = Math.max(0, Math.min(1 - nb.w, cx - nb.w / 2));
      nb.y = Math.max(0, Math.min(1 - nb.h, cy - nb.h / 2));
    } else {
      if (mode.includes("e")) nb.w = Math.max(0.05, Math.min(1 - ob.x, ob.w + dx));
      if (mode.includes("s")) nb.h = Math.max(0.05, Math.min(1 - ob.y, ob.h + dy));
      if (mode.includes("w")) { nb.x = Math.max(0, ob.x + dx); nb.w = Math.max(0.05, ob.w - dx); }
      if (mode.includes("n")) { nb.y = Math.max(0, ob.y + dy); nb.h = Math.max(0.05, ob.h - dy); }
    }
    setBox(nb);
  };

  const kbNum = parseInt(sizeInfo.kb);
  const sizeColor = targetKB
    ? kbNum > targetKB ? "#FF4444" : kbNum > targetKB * 0.8 ? "#FF9900" : "#22C55E"
    : "#22C55E";

  return (
    <div onClick={onCancel} style={{ position: "fixed", inset: 0, zIndex: 300, background: "#000000ee", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", padding: 12 }}>
      <div onClick={e => e.stopPropagation()} style={{ background: T.bgCard, border: `3px solid ${T.border}`, borderRadius: 16, padding: 14, width: "100%", maxWidth: "min(900px, 96vw)", maxHeight: "95vh", display: "flex", flexDirection: "column", gap: 10, animation: "popIn 0.2s ease" }}>

        {/* Header with live size */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <p style={{ fontFamily: "'Oswald',sans-serif", fontSize: 10, color: T.textMuted, letterSpacing: "0.15em" }}>DRAG · RESIZE · CROP</p>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span style={{ fontFamily: "'Oswald',sans-serif", fontSize: 10, color: T.textFaint, letterSpacing: "0.1em" }}>{sizeInfo.px}</span>
            <div style={{ background: estimating ? T.border : sizeColor + "22", border: `1.5px solid ${estimating ? T.border : sizeColor}`, borderRadius: 6, padding: "3px 10px", minWidth: 70, textAlign: "center", transition: "all 0.3s" }}>
              <span style={{ fontFamily: "'Oswald',sans-serif", fontSize: 12, fontWeight: 700, color: estimating ? T.textFaint : sizeColor, letterSpacing: "0.1em" }}>
                {estimating ? "…" : sizeInfo.kb}
              </span>
            </div>
            {targetKB && !estimating && kbNum > targetKB && (
              <span style={{ fontFamily: "'Oswald',sans-serif", fontSize: 9, color: "#FF4444", letterSpacing: "0.05em" }}>OVER LIMIT</span>
            )}
          </div>
        </div>

        {/* Ratio buttons */}
        <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
          {RATIOS.map(r => (
            <button key={r.label} onClick={() => applyRatio(r)} style={{
              padding: "5px 10px", borderRadius: 6, fontFamily: "'Oswald',sans-serif", fontSize: 10,
              fontWeight: 700, letterSpacing: "0.08em", cursor: "pointer", border: "1.5px solid",
              background: ratio?.label === r.label ? "#C8102E" : T.bgInput,
              borderColor: ratio?.label === r.label ? "#C8102E" : T.border,
              color: ratio?.label === r.label ? "#fff" : T.textMuted,
              transition: "all 0.15s",
            }}>{r.label}</button>
          ))}
        </div>

        {/* Crop area */}
        <div className="crop-area" style={{ position: "relative", width: "fit-content", maxWidth: "100%", margin: "0 auto", touchAction: "none", userSelect: "none", borderRadius: 8, overflow: "hidden", maxHeight: "55vh" }}
          onMouseMove={onMoveWithRatio} onMouseUp={onUp} onMouseLeave={onUp}
          onTouchMove={onMoveWithRatio} onTouchEnd={onUp}>
          <img ref={imgRef} src={src} alt="crop" style={{ width: "auto", height: "auto", maxWidth: "100%", maxHeight: "55vh", display: "block", background: "transparent" }}
            onLoad={() => {
              const img = imgRef.current;
              if (!img) return;
              if (!autoDetect) { setBox({ x: 0, y: 0, w: 1, h: 1 }); return; }
              // Try to auto-detect content bounds for transparent PNGs
              try {
                const offscreen = document.createElement('canvas');
                offscreen.width = img.naturalWidth;
                offscreen.height = img.naturalHeight;
                const ctx = offscreen.getContext('2d');
                ctx.drawImage(img, 0, 0);
                const { data: px, width: W, height: H } = ctx.getImageData(0, 0, img.naturalWidth, img.naturalHeight);
                let minX = W, minY = H, maxX = 0, maxY = 0, hasTransparency = false;
                for (let y = 0; y < H; y++) {
                  for (let x = 0; x < W; x++) {
                    const a = px[(y * W + x) * 4 + 3];
                    if (a < 10) { hasTransparency = true; continue; }
                    if (x < minX) minX = x; if (x > maxX) maxX = x;
                    if (y < minY) minY = y; if (y > maxY) maxY = y;
                  }
                }
                if (hasTransparency && maxX > minX && maxY > minY) {
                  // Add 1px padding, clamp to image bounds
                  const pad = 2;
                  minX = Math.max(0, minX - pad); minY = Math.max(0, minY - pad);
                  maxX = Math.min(W - 1, maxX + pad); maxY = Math.min(H - 1, maxY + pad);
                  setBox({ x: minX / W, y: minY / H, w: (maxX - minX) / W, h: (maxY - minY) / H });
                } else {
                  setBox({ x: 0, y: 0, w: 1, h: 1 });
                }
              } catch {
                setBox({ x: 0, y: 0, w: 1, h: 1 });
              }
            }} />
          {/* Dark overlay */}
          <div style={{ position: "absolute", inset: 0, pointerEvents: "none" }}>
            <div style={{ position: "absolute", top: 0, left: 0, right: 0, height: `${box.y * 100}%`, background: "#00000077" }} />
            <div style={{ position: "absolute", bottom: 0, left: 0, right: 0, height: `${(1 - box.y - box.h) * 100}%`, background: "#00000077" }} />
            <div style={{ position: "absolute", top: `${box.y * 100}%`, left: 0, width: `${box.x * 100}%`, height: `${box.h * 100}%`, background: "#00000077" }} />
            <div style={{ position: "absolute", top: `${box.y * 100}%`, right: 0, width: `${(1 - box.x - box.w) * 100}%`, height: `${box.h * 100}%`, background: "#00000077" }} />
          </div>
          {/* Magnifier — shows corner being dragged, positioned at opposite corner */}
          {activeHandle && activeHandle !== "drag" && (() => {
            // Position magnifier at opposite side from active handle
            const top = activeHandle.includes("s") ? "8px" : "auto";
            const bottom = activeHandle.includes("n") || (!activeHandle.includes("s") && !activeHandle.includes("n")) ? "8px" : "auto";
            const left = activeHandle.includes("e") ? "8px" : "auto";
            const right = activeHandle.includes("w") || (!activeHandle.includes("e") && !activeHandle.includes("w")) ? "8px" : "auto";
            return (
              <div style={{ position: "absolute", top, bottom, left, right, zIndex: 20, pointerEvents: "none", filter: "drop-shadow(0 2px 8px #00000088)" }}>
                <canvas ref={magCanvasRef} width={100} height={100} style={{ borderRadius: "50%", display: "block" }} />
              </div>
            );
          })()}
          <div onMouseDown={e => onDown(e, "drag")} onTouchStart={e => onDown(e, "drag")}
            style={{ position: "absolute", left: `${box.x * 100}%`, top: `${box.y * 100}%`, width: `${box.w * 100}%`, height: `${box.h * 100}%`, border: "2px solid #C8102E", boxSizing: "border-box", cursor: dragging ? "grabbing" : "grab" }}>
            {[33.3, 66.6].map(p => <div key={`v${p}`} style={{ position: "absolute", left: `${p}%`, top: 0, bottom: 0, width: 1, background: "#ffffff33" }} />)}
            {[33.3, 66.6].map(p => <div key={`h${p}`} style={{ position: "absolute", top: `${p}%`, left: 0, right: 0, height: 1, background: "#ffffff33" }} />)}
            {handles.map(h => (
              <div key={h.id} onMouseDown={e => onDown(e, h.id)} onTouchStart={e => onDown(e, h.id)}
                style={{ position: "absolute", width: 44, height: 44, display: "flex", alignItems: "center", justifyContent: "center", zIndex: 10, ...h.style }}>
                <div style={{
                  background: "#C8102E",
                  border: "2px solid #fff",
                  borderRadius: h.icon === "corner" ? 4 : h.icon === "h-edge" ? 3 : 3,
                  width:  h.icon === "corner" ? 12 : h.icon === "h-edge" ? 20 : 6,
                  height: h.icon === "corner" ? 12 : h.icon === "h-edge" ? 6  : 20,
                  boxShadow: "0 1px 4px #00000055",
                }} />
              </div>
            ))}
          </div>
        </div>

        {/* Buttons */}
        <div style={{ display: "flex", gap: 10 }}>
          <button onClick={onCancel} style={{ flex: 1, padding: "11px", background: T.bgInput, border: `2px solid ${T.border}`, borderRadius: 10, color: T.textMuted, fontFamily: "'Oswald',sans-serif", fontSize: 12, letterSpacing: "0.1em", cursor: "pointer" }}>CANCEL</button>
          <button onClick={doCrop} style={{ flex: 2, padding: "11px", background: "#C8102E", border: "none", borderRadius: 10, color: "#fff", fontFamily: "'Oswald',sans-serif", fontSize: 13, fontWeight: 700, letterSpacing: "0.1em", cursor: "pointer", boxShadow: "0 4px 14px #C8102E44" }}>✓ CROP & USE</button>
        </div>
      </div>
    </div>
  );
}

function CanSvg({ color, name }) {
  const initials = name.split(" ").map(w => w[0]).join("").slice(0, 3).toUpperCase();
  const uid = color.replace("#", "");
  return (
    <svg viewBox="0 0 80 130" xmlns="http://www.w3.org/2000/svg" style={{ width: "100%", height: "100%", filter: "drop-shadow(0 6px 12px #00000033)" }}>
      <defs>
        <linearGradient id={`b${uid}`} x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stopColor="#00000044" /><stop offset="20%" stopColor={color + "dd"} />
          <stop offset="50%" stopColor={color} /><stop offset="80%" stopColor={color + "dd"} />
          <stop offset="100%" stopColor="#00000055" />
        </linearGradient>
        <linearGradient id={`mt${uid}`} x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stopColor="#888" /><stop offset="40%" stopColor="#ddd" /><stop offset="60%" stopColor="#bbb" /><stop offset="100%" stopColor="#777" />
        </linearGradient>
        <linearGradient id={`mb${uid}`} x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stopColor="#666" /><stop offset="50%" stopColor="#aaa" /><stop offset="100%" stopColor="#555" />
        </linearGradient>
      </defs>
      <ellipse cx="40" cy="14" rx="20" ry="5.5" fill={`url(#mt${uid})`} />
      <rect x="20" y="14" width="40" height="4" fill={`url(#mt${uid})`} />
      <rect x="20" y="18" width="40" height="90" fill={`url(#b${uid})`} />
      <rect x="20" y="108" width="40" height="4" fill={`url(#mb${uid})`} />
      <ellipse cx="40" cy="112" rx="20" ry="5.5" fill={`url(#mb${uid})`} />
      <rect x="24" y="20" width="5" height="86" rx="2.5" fill="#ffffff22" />
      <rect x="20" y="38" width="40" height="2" fill="#ffffff18" />
      <rect x="20" y="88" width="40" height="2" fill="#ffffff18" />
      <text x="40" y="70" textAnchor="middle" fontFamily="Georgia,serif" fontSize="14" fontWeight="bold" fill="white" style={{ filter: "drop-shadow(0 1px 3px #0008)" }}>{initials}</text>
      <ellipse cx="40" cy="10" rx="6" ry="2.5" fill="#ccc" />
      <rect x="37" y="6" width="6" height="5" rx="1.5" fill="#bbb" />
    </svg>
  );
}

// ─── SHARED UI ───────────────────────────────────────────────────────────────

function ModalShell({ onClose, children, T, preventBackdropClose = false, confirmClose = null, maxWidth = "min(780px, 95vw)", padding = "36px 28px" }) {
  const handleClose = () => {
    if (confirmClose && !window.confirm(confirmClose)) return;
    onClose();
  };
  // Escape closes the modal (respecting confirmClose, same as the backdrop/× button).
  useEffect(() => {
    const handler = (e) => { if (e.key === "Escape") handleClose(); };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div onClick={preventBackdropClose ? undefined : handleClose} style={{ position: "fixed", inset: 0, zIndex: 200, background: "#000000bb", backdropFilter: "blur(6px)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
      <div onClick={e => e.stopPropagation()} style={{
        background: "#ffffff",
        border: `3px solid ${T.border}`, borderRadius: 20,
        padding, width: "100%", maxWidth,
        maxHeight: "90vh", overflowY: "auto", position: "relative",
        boxShadow: "0 24px 64px #00000077",
        animation: "popIn 0.28s cubic-bezier(.34,1.56,.64,1)",
      }}>
        {["tl", "tr", "bl", "br"].map(p => (
          <div key={p} style={{ position: "absolute", top: p[0] === "t" ? 12 : "auto", bottom: p[0] === "b" ? 12 : "auto", left: p[1] === "l" ? 14 : "auto", right: p[1] === "r" ? 14 : "auto", color: "#C8102E", fontSize: 12, opacity: 0.35 }}>★</div>
        ))}
        <button onClick={handleClose} style={{ position: "absolute", top: 14, right: 14, background: "#C8102E", border: "none", color: "#fff", borderRadius: "50%", width: 28, height: 28, cursor: "pointer", fontSize: 15, display: "flex", alignItems: "center", justifyContent: "center" }}>×</button>
        {children}
      </div>
    </div>
  );
}

function TagPill({ tag, active, onClick, onRemove, T, count }) {
  return (
    <span onClick={onClick} style={{
      padding: "3px 10px", borderRadius: "999px", fontSize: 10,
      fontFamily: "'Oswald',sans-serif", letterSpacing: "0.06em",
      background: active ? "#C8102E" : (T ? T.bgCard : "#fff1e8"),
      color: active ? "#fff" : "#C8102E",
      border: `1.5px solid ${active ? "#C8102E" : "#C8102E44"}`,
      cursor: onClick || onRemove ? "pointer" : "default",
      display: "inline-flex", alignItems: "center", gap: 4,
      userSelect: "none", transition: "all 0.15s",
    }}>
      #{tag}
      {count != null && <span style={{ background: active ? "#ffffff33" : "#C8102E22", borderRadius: "999px", padding: "0px 5px", fontSize: 9, fontWeight: 700 }}>{count}</span>}
      {onRemove && <span onClick={e => { e.stopPropagation(); onRemove(); }} style={{ fontWeight: 900, opacity: 0.7 }}>×</span>}
    </span>
  );
}

// Collapsible tag pill section, collapsed by default once there are more than a
// handful of tags. Keeps the filter panel compact on mobile (where wrapping
// dozens of tag pills could otherwise eat half the screen) while still showing
// everything with one tap, on any screen size. Used for the "Other" tags group
// as well as the "Brand" tags group (both can grow long in large collections).
function CollapsibleOtherTags({ tags, activeTags, tagCounts, onToggleTag, T, label, collapseAt = 8, previewCount = 6 }) {
  const [expanded, setExpanded] = useState(false);
  if (tags.length === 0) return null;
  const needsCollapse = tags.length > collapseAt;
  const visible = (needsCollapse && !expanded) ? tags.slice(0, previewCount) : tags;
  const hiddenCount = tags.length - visible.length;
  return (
    <div>
      {label && <p style={{ fontFamily: "'Oswald',sans-serif", fontSize: 7, color: T.textFaint, letterSpacing: "0.18em", marginBottom: 5 }}>{label}</p>}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 5, alignItems: "center" }}>
        {visible.map(tag => <TagPill key={tag} tag={tag} active={activeTags.includes(tag)} count={tagCounts[tag]} onClick={() => onToggleTag(tag)} T={T} />)}
        {needsCollapse && (
          <span onClick={() => setExpanded(e => !e)} style={{
            padding: "3px 10px", borderRadius: "999px", fontSize: 10,
            fontFamily: "'Oswald',sans-serif", letterSpacing: "0.06em",
            background: "transparent", color: T.textMuted,
            border: `1.5px dashed ${T.border}`, cursor: "pointer", userSelect: "none",
          }}>
            {expanded ? "▲ show less" : `▼ +${hiddenCount} more`}
          </span>
        )}
      </div>
    </div>
  );
}

// ─── SHARED TAG/COUNTRY FILTER LOGIC (used by CollectionPage + WishlistPage) ──
// Both pages ran an identical tag-narrowing → count → sort → group-by-role
// pipeline, and an identical filter-panel JSX block. Extracted here so a future
// fix/tweak only needs to happen once instead of being mirrored by hand across
// both pages (which is how these two drifted slightly out of sync before —
// e.g. Collection's `allTagsRaw` wasn't alphabetically sorted while Wishlist's
// was; both now sort, matching Wishlist's original — this only affects the
// order tags appear in the Add/Edit autocomplete suggestions, nothing else).
function useTagFilterPipeline(items, { activeTags, tagRoles, customColors, tagSearch, tagSortMode = "alpha" }) {
  return useMemo(() => {
    const itemsForTagOptions = activeTags.length > 0 ? items.filter(it => activeTags.every(t => it.tags.includes(t))) : items;
    const allTagsRaw = [...new Set([...activeTags, ...itemsForTagOptions.flatMap(it => it.tags)])].sort();
    const tagCounts = itemsForTagOptions.reduce((acc, it) => { it.tags.forEach(t => { acc[t] = (acc[t] || 0) + 1; }); return acc; }, {});
    const allTagsSorted = tagSortMode === "count"
      ? [...allTagsRaw].sort((a, b) => (tagCounts[b] || 0) - (tagCounts[a] || 0) || a.localeCompare(b))
      : allTagsRaw;
    // Three distinct groups: Brand (has a color), Size (marked via tag role), Other (neither)
    const sizeTagsAll = allTagsSorted.filter(t => tagRoles[t] === "size");
    const brandTagsAll = allTagsSorted.filter(t => tagRoles[t] !== "size" && (customColors[t] || BRAND_COLORS[t]));
    const otherTagsAll = allTagsSorted.filter(t => tagRoles[t] !== "size" && !customColors[t] && !BRAND_COLORS[t]);
    const tagSearchLow = tagSearch.trim().toLowerCase();
    return {
      allTagsRaw,
      tagCounts,
      allTags: tagSearchLow ? otherTagsAll.filter(t => t.includes(tagSearchLow)) : otherTagsAll,
      brandTags: tagSearchLow ? brandTagsAll.filter(t => t.includes(tagSearchLow)) : brandTagsAll,
      sizeTags: tagSearchLow ? sizeTagsAll.filter(t => t.includes(tagSearchLow)) : sizeTagsAll,
    };
  }, [items, activeTags, tagSortMode, tagRoles, customColors, tagSearch]);
}

// Shared tag-filter panel: tag search box, optional A→Z/# sort toggle (pass
// tagSortMode+setTagSortMode to show it, omit for pages that don't need it),
// and the Brand/Size/Other tag pill groups. Used by both CollectionPage and
// WishlistPage — previously two independent, drift-prone copies of this JSX.
function TagFilterPanel({ T, L, allTagsRaw, tagSearch, setTagSearch, activeTags, setActiveTags, brandTags, sizeTags, allTags, tagCounts, tagSortMode, setTagSortMode }) {
  if (allTagsRaw.length === 0) return null;
  const toggleTag = tag => setActiveTags(p => p.includes(tag) ? p.filter(x => x !== tag) : [...p, tag]);
  return (
    <div style={{ marginBottom: 12, padding: "12px 16px", background: "#f0ece6", border: `2px solid ${T.border}`, borderRadius: 11 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 9, gap: 8 }}>
        <p style={{ fontFamily: "'Oswald',sans-serif", fontSize: 8, color: T.textMuted, letterSpacing: "0.2em", flexShrink: 0 }}>{L.filterTag}</p>
        <input value={tagSearch} onChange={e => setTagSearch(e.target.value)} placeholder={L.searchTags || "search tags…"}
          style={{ flex: 1, maxWidth: 160, padding: "3px 9px", background: T.bgCard, border: `1.5px solid ${T.border}`, borderRadius: 999, color: T.text, fontFamily: "Georgia,serif", fontSize: 11 }} />
        {setTagSortMode && (
          <button onClick={() => setTagSortMode(m => m === "alpha" ? "count" : "alpha")}
            style={{ background: "none", border: `1px solid ${T.border}`, borderRadius: 6, padding: "2px 8px", color: T.textMuted, fontFamily: "'Oswald',sans-serif", fontSize: 8, cursor: "pointer", letterSpacing: "0.08em", flexShrink: 0 }}>
            {tagSortMode === "alpha" ? "A→Z" : "#"}
          </button>
        )}
        {activeTags.length > 0 && <span onClick={() => setActiveTags([])} style={{ padding: "3px 8px", color: T.textFaint, fontFamily: "'Oswald',sans-serif", fontSize: 10, cursor: "pointer", textDecoration: "underline", flexShrink: 0 }}>{L.clear}</span>}
      </div>

      {brandTags.length > 0 && (
        <div style={{ marginBottom: 9 }}>
          <CollapsibleOtherTags
            tags={brandTags}
            activeTags={activeTags}
            tagCounts={tagCounts}
            onToggleTag={toggleTag}
            T={T}
            label={L.brandTagsLabel || "BRAND"}
          />
        </div>
      )}

      {sizeTags.length > 0 && (
        <div style={{ marginBottom: 9 }}>
          <p style={{ fontFamily: "'Oswald',sans-serif", fontSize: 7, color: T.textFaint, letterSpacing: "0.18em", marginBottom: 5 }}>{L.sizeTags || "SIZE"}</p>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
            {sizeTags.map(tag => <TagPill key={tag} tag={tag} active={activeTags.includes(tag)} count={tagCounts[tag]} onClick={() => toggleTag(tag)} T={T} />)}
          </div>
        </div>
      )}

      {allTags.length > 0 && (
        <CollapsibleOtherTags
          tags={allTags}
          activeTags={activeTags}
          tagCounts={tagCounts}
          onToggleTag={toggleTag}
          T={T}
          label={(brandTags.length > 0 || sizeTags.length > 0) ? (L.otherTagsLabel || "OTHER") : null}
        />
      )}
    </div>
  );
}

// Shared country-filter pill row. Used by both CollectionPage and WishlistPage.
function CountryFilterPanel({ T, L, allCountries, items, activeCountry, setActiveCountry }) {
  if (allCountries.length === 0) return null;
  return (
    <div style={{ marginBottom: 12, padding: "12px 16px", background: "#f0ece6", border: `2px solid ${T.border}`, borderRadius: 11 }}>
      <p style={{ fontFamily: "'Oswald',sans-serif", fontSize: 8, color: T.textMuted, letterSpacing: "0.2em", marginBottom: 7 }}>{L.filterCountry}</p>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
        {allCountries.map(country => {
          const count = items.filter(it => (it.countries || []).includes(country)).length;
          const active = activeCountry === country;
          return (
            <button key={country} onClick={() => setActiveCountry(active ? null : country)} style={{
              padding: "5px 12px", borderRadius: "999px",
              fontFamily: "Georgia, serif", fontSize: 12,
              background: active ? "#C8102E" : T.bgCard,
              color: active ? "#fff" : T.text,
              border: `1.5px solid ${active ? "#C8102E" : T.border}`,
              cursor: "pointer", transition: "all 0.15s",
              display: "flex", alignItems: "center", gap: 6,
            }}>
              {(() => { const rc = resolveCountry(country); return rc?.iso2 ? <FlagImg iso2={rc.iso2} name={rc.name} /> : null; })()}
              {country}
              <span style={{ fontFamily: "'Oswald',sans-serif", fontSize: 9, background: active ? "#ffffff33" : "#C8102E22", color: active ? "#fff" : "#C8102E", borderRadius: "999px", padding: "0 5px" }}>{count}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

// Grid modes in zoom order: grid4 → grid3 → grid2 → tile (tile = 1 per row)
const GRID_MODES = ["grid4", "grid3", "grid2", "tile"];

// Tracks whether the viewport is phone-sized, so the grid can use fixed column
// counts on mobile (where auto-fill/minmax can make two zoom levels collapse to
// the same column count) while keeping the original desktop behavior of filling
// the wide screen with more columns than the mode's "base" number.
function useIsMobile(breakpoint = 640) {
  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth <= breakpoint : false
  );
  useEffect(() => {
    const mq = window.matchMedia(`(max-width: ${breakpoint}px)`);
    const onChange = () => setIsMobile(mq.matches);
    onChange();
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [breakpoint]);
  return isMobile;
}

// Column template per grid mode.
// - On mobile: FIXED column counts (4, 3, or 2 per row) so every zoom level is
//   visually distinct regardless of exact screen width.
// - On desktop: grid4/grid3 use auto-fill with a minmax floor so the grid fills
//   the full available width with MORE columns than the base count on wide
//   screens, instead of stretching a fixed number of oversized cards. grid2
//   stays a fixed 2 columns everywhere since it's meant to feel like a
//   deliberate close-up "zoomed in" view.
function gridColumnsFor(viewMode, isMobile) {
  if (viewMode === "grid2") return "repeat(2, 1fr)";
  if (isMobile) {
    if (viewMode === "grid4") return "repeat(4, 1fr)";
    return "repeat(3, 1fr)"; // grid3
  }
  if (viewMode === "grid4") return "repeat(auto-fill, minmax(110px, 1fr))";
  return "repeat(auto-fill, minmax(170px, 1fr))"; // grid3
}

// Ctrl/Cmd + scroll wheel cycles through grid zoom levels
function makeGridZoomWheelHandler(viewMode, setViewMode) {
  return (e) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    const idx = GRID_MODES.indexOf(viewMode);
    if (idx === -1) return;
    if (e.deltaY < 0 && idx < GRID_MODES.length - 1) setViewMode(GRID_MODES[idx + 1]); // scroll up = zoom in (bigger cards)
    else if (e.deltaY > 0 && idx > 0) setViewMode(GRID_MODES[idx - 1]); // scroll down = zoom out (smaller cards)
  };
}

// Admin-only sort prefs (method + scope), persisted in localStorage. Everyone else
// gets opts = null, so the Collection sorts by avgColor exactly as before.
const COLOR_SORT_KEY = "cv_color_sort";
function readColorSortPrefs() {
  const fallback = { methodId: getActiveColorMethodId(), scope: DEFAULT_SORT_SCOPE };
  try {
    const p = JSON.parse(localStorage.getItem(COLOR_SORT_KEY) || "{}");
    return { methodId: p.methodId || fallback.methodId, scope: { ...DEFAULT_SORT_SCOPE, ...(p.scope || {}) } };
  } catch {
    return fallback;
  }
}
function useColorSortPrefs(isAdmin) {
  const [prefs, setPrefs] = useState(readColorSortPrefs);
  const update = patch => setPrefs(prev => {
    const next = { ...prev, ...patch, scope: { ...prev.scope, ...(patch.scope || {}) } };
    try { localStorage.setItem(COLOR_SORT_KEY, JSON.stringify(next)); } catch { /* storage unavailable */ }
    return next;
  });
  const opts = useMemo(() => (isAdmin ? { methodId: prefs.methodId, scope: prefs.scope } : null), [isAdmin, prefs]);
  return {
    opts,
    methodId: prefs.methodId,
    scope: prefs.scope,
    setMethodId: id => update({ methodId: id }),
    setScope: patch => update({ scope: patch }),
  };
}

// Admin switches shown above the sort bar when sorting by colour.
// Exact start hue (0-359°) with slider, number box, a preview of the spectrum order, and presets.
function StartHuePicker({ T, scope, setScope }) {
  const startHue = startHueOf(scope.hueStart);
  const set = h => {
    const v = Math.max(0, Math.min(359, Math.round(h)));
    setScope({ hueStart: hueStartFromStartHue(v) });
  };
  const preview = `linear-gradient(to right, ${Array.from({ length: 13 }, (_, i) => `hsl(${(startHue + i * 30) % 360} 100% 50%)`).join(", ")})`;
  const label = { fontFamily: "'Oswald',sans-serif", fontSize: 9, color: T.textFaint, letterSpacing: "0.15em", minWidth: 70 };
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <span style={label}>START HUE</span>
        <input type="number" min={0} max={359} value={startHue} onChange={e => { const v = parseInt(e.target.value, 10); if (!Number.isNaN(v)) set(v); }}
          style={{ width: 70, padding: "4px 6px", background: T.bgInput, border: `1.5px solid ${T.border}`, borderRadius: 6, color: T.text, fontFamily: "'Oswald',sans-serif", fontSize: 12 }} />
        <span style={{ fontFamily: "'Oswald',sans-serif", fontSize: 12, color: T.textMuted }}>°</span>
      </div>
      <input type="range" min={0} max={359} value={startHue} onChange={e => set(parseInt(e.target.value, 10))} style={{ width: "100%", accentColor: "#C8102E" }} />
      <div title="Colours in the order they sort, starting at the chosen hue" style={{ height: 8, borderRadius: 4, background: preview, border: `1px solid ${T.border}` }} />
      <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
        {START_HUE_PRESETS.map(p => {
          const on = p.startHue === startHue;
          return (
            <button key={p.name} onClick={() => set(p.startHue)} style={{ padding: "2px 8px", borderRadius: 999, cursor: "pointer", fontFamily: "'Oswald',sans-serif", fontSize: 9, letterSpacing: "0.05em", background: on ? "#C8102E" : T.bgCard, color: on ? "#fff" : T.textMuted, border: `1.5px solid ${on ? "#C8102E" : T.border}` }}>{p.name}</button>
          );
        })}
      </div>
    </div>
  );
}

function ColorSortControls({ T, controls }) {
  const { methodId, setMethodId, scope, setScope, notComputed, total } = controls;
  const idx = Math.max(0, COLOR_METHODS.findIndex(m => m.id === methodId));
  const step = d => setMethodId(COLOR_METHODS[(idx + d + COLOR_METHODS.length) % COLOR_METHODS.length].id);
  const chip = (on, label, onClick, key) => (
    <button key={key} onClick={onClick} style={{ padding: "3px 9px", borderRadius: 999, fontFamily: "'Oswald',sans-serif", fontSize: 10, letterSpacing: "0.06em", cursor: "pointer", background: on ? "#C8102E" : T.bgCard, color: on ? "#fff" : T.textMuted, border: `1.5px solid ${on ? "#C8102E" : T.border}` }}>{label}</button>
  );
  const group = (title, options, value, onPick) => (
    <div style={{ display: "flex", alignItems: "center", gap: 5, flexWrap: "wrap" }}>
      <span style={{ fontFamily: "'Oswald',sans-serif", fontSize: 9, color: T.textFaint, letterSpacing: "0.15em", marginRight: 4, minWidth: 70 }}>{title}</span>
      {options.map(o => chip(o.v === value, o.l, () => onPick(o.v), String(o.v)))}
    </div>
  );
  const GREY = [{ v: 5, l: "strict" }, { v: 12, l: "normal" }, { v: 25, l: "loose" }];
  const WITHIN = [{ v: "light-asc", l: "dark→light" }, { v: "light-desc", l: "light→dark" }, { v: "sat-desc", l: "vivid first" }, { v: "sat-asc", l: "muted first" }];
  const GREY_ORDER = [{ v: "asc", l: "black→white" }, { v: "desc", l: "white→black" }];
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8, padding: "10px 12px", marginBottom: 12, border: `1.5px dashed ${T.border}`, borderRadius: 10, background: T.bgCard }}>
      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
        <span style={{ fontFamily: "'Oswald',sans-serif", fontSize: 9, color: T.textFaint, letterSpacing: "0.15em", marginRight: 4, minWidth: 70 }}>🎨 METHOD</span>
        {chip(false, "◀", () => step(-1), "prev")}
        <span style={{ fontFamily: "'Oswald',sans-serif", fontSize: 12, fontWeight: 700, color: "#C8102E", minWidth: 130, textAlign: "center" }}>{COLOR_METHODS[idx].label}</span>
        {chip(false, "▶", () => step(1), "next")}
        <span style={{ width: 8 }} />
        {COLOR_METHODS.map(m => chip(m.id === methodId, m.label, () => setMethodId(m.id), m.id))}
      </div>
      <StartHuePicker T={T} scope={scope} setScope={setScope} />
      {group("GREYS", GREY, scope.greyThreshold, v => setScope({ greyThreshold: v }))}
      {group("WITHIN", WITHIN, scope.within, v => setScope({ within: v }))}
      {group("GREY ORDER", GREY_ORDER, scope.greyOrder, v => setScope({ greyOrder: v }))}
      {notComputed > 0 && (
        <div style={{ fontSize: 10, color: "#C8102E", fontFamily: "'Oswald',sans-serif" }}>
          ⚠ {notComputed} of {total} cans have no per-method colours yet — an admin needs to run 🎨 Recompute Colors.
        </div>
      )}
      <ColorVotePanel T={T} methodId={methodId} scope={scope} setMethodId={setMethodId} setScope={setScope} />
    </div>
  );
}

// Voting: testers (and admins) pick the colour method that looks best. One vote per
// browser; each vote is saved with the switch settings in use, so combinations can be compared.
function getVoterId() {
  let id = localStorage.getItem("cv_voter_id");
  if (!id) {
    id = (globalThis.crypto && crypto.randomUUID) ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    localStorage.setItem("cv_voter_id", id);
  }
  return id;
}
function ColorVotePanel({ T, methodId, scope, setMethodId, setScope }) {
  const [votes, setVotes] = useState(null);
  const [err, setErr] = useState("");
  const voter = useMemo(getVoterId, []);
  const load = () => db.getColorVotes()
    .then(rows => setVotes(rows || []))
    .catch(() => { setErr("Could not load votes — run supabase/migration_color_votes.sql"); setVotes([]); });
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const rows = votes || [];
  const ranking = useMemo(() => tallyConfigs(rows), [rows.length, votes]); // eslint-disable-line react-hooks/exhaustive-deps
  const mine = rows.find(v => v.voter === voter);
  const myKey = mine ? configKey(mine.method, mine.scope) : null;
  const currentKey = configKey(methodId, scope);
  const maxCount = ranking.length ? ranking[0].count : 1;

  const castVote = async () => {
    setErr("");
    try { await db.setColorVote(voter, methodId, scope); await load(); }
    catch { setErr("Vote failed — check the color_votes table exists"); }
  };
  const loadConfig = entry => { setMethodId(entry.method); setScope(entry.scope); };

  const panelLabel = { fontFamily: "'Oswald',sans-serif", fontSize: 9, color: T.textFaint, letterSpacing: "0.15em", marginBottom: 6 };
  return (
    <div style={{ borderTop: `1px dashed ${T.border}`, paddingTop: 10, display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={panelLabel}>🗳️ VOTE FOR A CONFIG — the switches above are what you vote for</div>
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <span style={{ fontSize: 11, color: T.text, fontFamily: "Georgia,serif", flex: "1 1 220px" }}>{configLabel(methodId, scope)}</span>
        <button onClick={castVote} disabled={myKey === currentKey} style={{ padding: "6px 12px", borderRadius: 999, cursor: myKey === currentKey ? "default" : "pointer", fontFamily: "'Oswald',sans-serif", fontSize: 10, fontWeight: 700, letterSpacing: "0.06em", background: myKey === currentKey ? "#C8102E" : T.bgCard, color: myKey === currentKey ? "#fff" : "#C8102E", border: "1.5px solid #C8102E" }}>
          {myKey === currentKey ? "★ YOUR VOTE" : "VOTE FOR THIS CONFIG"}
        </button>
      </div>

      {votes === null && <div style={{ fontSize: 10, color: T.textFaint }}>Loading votes…</div>}
      {votes !== null && ranking.length === 0 && <div style={{ fontSize: 10, color: T.textFaint, fontFamily: "Georgia,serif" }}>No votes yet — be the first.</div>}
      {ranking.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <div style={{ ...panelLabel, marginBottom: 2 }}>RANKING · {rows.length} VOTE{rows.length === 1 ? "" : "S"} · TAP TO LOAD A CONFIG</div>
          {ranking.slice(0, 10).map((e, idx) => {
            const isMine = e.key === myKey;
            return (
              <button key={e.key} onClick={() => loadConfig(e)} title="Load this config into the switches" style={{ position: "relative", overflow: "hidden", textAlign: "left", padding: "6px 10px", borderRadius: 8, cursor: "pointer", background: T.bgCard, border: `1.5px solid ${isMine ? "#C8102E" : T.border}`, color: T.text, fontFamily: "Georgia,serif", fontSize: 11 }}>
                <span style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: `${(e.count / maxCount) * 100}%`, background: isMine ? "#C8102E33" : `${T.border}66` }} />
                <span style={{ position: "relative", display: "flex", justifyContent: "space-between", gap: 8 }}>
                  <span>{idx + 1}. {isMine ? "★ " : ""}{e.label}</span>
                  <span style={{ fontFamily: "'Oswald',sans-serif", fontWeight: 700, color: "#C8102E" }}>{e.count}</span>
                </span>
              </button>
            );
          })}
        </div>
      )}
      {err && <div style={{ fontSize: 10, color: "#C8102E", fontFamily: "'Oswald',sans-serif" }}>{err}</div>}
    </div>
  );
}

function SortBar({ sort, setSort, viewMode, setViewMode, T, L }) {
  const sorts = [
    { v: "newest", l: L.sortNewest },
    { v: "oldest", l: L.sortOldest },
    { v: "az", l: L.sortAZ },
    { v: "za", l: L.sortZA },
    { v: "brand", l: L.sortBrand },
    { v: "tag", l: L.sortTag },
    { v: "size_asc", l: L.sortSizeAsc },
    { v: "size_desc", l: L.sortSizeDesc },
    { v: "color", l: L.sortColor },
    { v: "countries", l: L.sortCountries },
  ];

  const curIdx = GRID_MODES.indexOf(viewMode);
  const canZoomIn = curIdx > 0;
  const canZoomOut = curIdx < GRID_MODES.length - 1;

  const btnStyle = (active) => ({
    padding: "4px 10px", borderRadius: "999px",
    fontFamily: "'Oswald',sans-serif", fontSize: 10, letterSpacing: "0.1em",
    background: active ? "#C8102E" : T.bgCard,
    color: active ? "#fff" : T.textMuted,
    border: `1.5px solid ${active ? "#C8102E" : T.border}`,
    cursor: "pointer", transition: "all 0.15s",
  });

  const iconFor = (v) => v === "collage" ? "▩" : v === "grid4" ? "▦" : v === "grid3" ? "⊞" : v === "grid2" ? "▣" : "▤";

  return (
    <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 16 }}>
      <span style={{ fontFamily: "'Oswald',sans-serif", fontSize: 9, color: T.textMuted, letterSpacing: "0.2em" }}>{L.sortLabel}</span>
      {sorts.map(s => (
        <button key={s.v} onClick={() => setSort(s.v)} style={btnStyle(sort === s.v)}>{s.l}</button>
      ))}
      <div style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 4 }}>
        {/* Zoom out (smaller cards, more per row) */}
        <button
          onClick={() => canZoomIn && setViewMode(GRID_MODES[curIdx - 1])}
          title="Zoom out"
          style={{ ...btnStyle(false), opacity: canZoomIn ? 1 : 0.3, padding: "4px 8px", fontSize: 14 }}>−</button>
        {/* Current mode icon */}
        {GRID_MODES.map(v => (
          <button key={v} onClick={() => setViewMode(v)} style={btnStyle(viewMode === v)} title={v}>
            {iconFor(v)}
          </button>
        ))}
        {/* Collage: cans tiled edge-to-edge, no cards or gaps */}
        <button onClick={() => setViewMode("collage")} style={btnStyle(viewMode === "collage")} title="Collage">{iconFor("collage")}</button>
        {/* Zoom in (bigger cards, fewer per row) */}
        <button
          onClick={() => canZoomOut && setViewMode(GRID_MODES[curIdx + 1])}
          title="Zoom in"
          style={{ ...btnStyle(false), opacity: canZoomOut ? 1 : 0.3, padding: "4px 8px", fontSize: 14 }}>+</button>
      </div>
    </div>
  );
}

function extractBrand(name) {
  return (name || "").trim().split(/\s+/)[0].toLowerCase();
}
function parseSizeMl(tag) {
  if (!tag) return null;
  const m = String(tag).toLowerCase().replace(",", ".").match(/([\d.]+)\s*(ml|cl|l|oz|fl\.?\s?oz)?/);
  if (!m || !m[1]) return null;
  const n = parseFloat(m[1]);
  if (isNaN(n)) return null;
  const unit = (m[2] || "ml").replace(/\./g, "").replace(/\s/g, "");
  if (unit === "l") return n * 1000;
  if (unit === "cl") return n * 10;
  if (unit === "oz" || unit === "floz") return n * 29.5735;
  return n; // ml (default)
}
function getSizeMl(can, tagRoles) {
  const sizeTag = (can.tags || []).find(t => tagRoles[t] === "size");
  return sizeTag ? parseSizeMl(sizeTag) : null;
}
function sortCans(cans, sort, tagRoles = {}, colorOpts = null) {
  return [...cans].sort((a, b) => {
    if (sort === "newest") return b.addedAt - a.addedAt;
    if (sort === "oldest") return a.addedAt - b.addedAt;
    if (sort === "az") return a.name.localeCompare(b.name);
    if (sort === "za") return b.name.localeCompare(a.name);
    if (sort === "brand") return extractBrand(a.name).localeCompare(extractBrand(b.name));
    if (sort === "tag") { const ta = (a.tags[0] || ""); const tb = (b.tags[0] || ""); return ta.localeCompare(tb) || a.name.localeCompare(b.name); }
    if (sort === "size_asc") {
      const sa = getSizeMl(a, tagRoles), sb = getSizeMl(b, tagRoles);
      if (sa === null && sb === null) return a.name.localeCompare(b.name);
      if (sa === null) return 1; if (sb === null) return -1;
      return sa - sb || a.name.localeCompare(b.name);
    }
    if (sort === "size_desc") {
      const sa = getSizeMl(a, tagRoles), sb = getSizeMl(b, tagRoles);
      if (sa === null && sb === null) return a.name.localeCompare(b.name);
      if (sa === null) return 1; if (sb === null) return -1;
      return sb - sa || a.name.localeCompare(b.name);
    }
    if (sort === "color") {
      // colorOpts = admin's method + scope; null = everyone else, who sort by avgColor as before
      const scope = colorOpts?.scope || DEFAULT_SORT_SCOPE;
      const valueOf = c => (colorOpts ? colorValueOf(c, colorOpts.methodId) : (c.avgColor || null));
      return compareColorHexWith(valueOf(a), valueOf(b), scope) || a.name.localeCompare(b.name);
    }
    if (sort === "countries") return (b.countries || []).length - (a.countries || []).length;
    return 0;
  });
}

// ─── ADD / EDIT MODAL ────────────────────────────────────────────────────────

function AddEditModal({ T, onSave, onClose, initial = {}, extraFields = [], folder = "collection", allTags = [], existingCans = [] }) {
  const [name, setName] = useState(initial.name || "");
  const [tagInput, setTagInput] = useState("");
  const [tags, setTags] = useState(initial.tags || []);
  const [image, setImage] = useState(initial.image || null);
  const [avgColor, setAvgColor] = useState(initial.avgColor || null);
  const [colorMethods, setColorMethods] = useState(initial.colorMethods || null);
  const [note, setNote] = useState(initial.note || "");
  const [countries, setCountries] = useState(initial.countries || []);
  const [drag, setDrag] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadErr, setUploadErr] = useState("");
  const [cropSrc, setCropSrc] = useState(null);
  const [pendingFile, setPendingFile] = useState(null);
  const [tagSuggestions, setTagSuggestions] = useState([]);
  const [dateUnknown, setDateUnknown] = useState(initial.dateUnknown || false);
  // date picker value as YYYY-MM-DD string
  const [dateVal, setDateVal] = useState(() => {
    const ts = initial.addedAt || Date.now();
    return new Date(ts).toISOString().slice(0, 10);
  });
  const fileRef = useRef();
  // Warn (never block) when adding something that looks like an existing can.
  const similarCans = useMemo(
    () => initial.id ? [] : findSimilarCans({ name, tags, countries }, existingCans),
    [name, tags, countries, existingCans, initial.id]
  );

  const getTagSuggestions = (q) => {
    if (!q.trim()) return setTagSuggestions([]);
    const low = q.toLowerCase().replace(/\s+/g, "-");
    const starts = [], contains = [];
    for (const t of allTags) {
      if (tags.includes(t)) continue;
      if (t.startsWith(low)) starts.push(t);
      else if (t.includes(low)) contains.push(t);
    }
    setTagSuggestions([...starts.sort(), ...contains.sort()].slice(0, 6));
  };

  const addTag = (raw) => {
    const t = (raw || tagInput).trim().toLowerCase().replace(/\s+/g, "-");
    if (t && !tags.includes(t)) setTags([...tags, t]);
    setTagInput(""); setTagSuggestions([]);
  };

  const handleFile = (f) => {
    if (!f || !f.type.startsWith("image/")) return;
    // Show cropper first
    const url = URL.createObjectURL(f);
    setPendingFile(f);
    setCropSrc(url);
  };

  const handleCropped = async (croppedFile) => {
    setCropSrc(null);
    setPendingFile(null);
    setUploading(true); setUploadErr("");
    const oldImage = image; // capture the photo we're about to replace, so we can delete it once the new one is safely up
    try {
      const compressed = await compressCanPhoto(croppedFile);
      computeAllColorMethods(compressed).then(cm => { setColorMethods(cm); setAvgColor(cm ? cm[getActiveColorMethodId()] || null : null); }); // fire-and-forget, doesn't block upload
      const res = await fetch("/api/upload", {
        method: "POST",
        headers: {
          "Content-Type": "image/jpeg",
          "x-filename": `${folder}/${Date.now()}.jpg`,
          "x-canvault-auth": atob(_PH),
        },
        body: compressed,
      });
      if (res.ok) {
        const { url } = await res.json();
        setImage(url);
        deleteOldBlobIfReplaced(oldImage, url);
      } else {
        const err = await res.json().catch(() => ({}));
        throw new Error(`${res.status}: ${err.error || "unknown"}`);
      }
    } catch (err) {
      const r = new FileReader(); r.onload = e => setImage(e.target.result); r.readAsDataURL(croppedFile);
      setUploadErr(`⚠️ Blob failed (${err.message}) — saved locally`);
    } finally {
      setUploading(false);
    }
  };

  return (
    <>
    {cropSrc && <CropModal src={cropSrc} T={T} quality={0.85} targetKB={150} onCrop={handleCropped} onCancel={() => { setCropSrc(null); setPendingFile(null); URL.revokeObjectURL(cropSrc); }} />}
    <ModalShell onClose={onClose} T={T} preventBackdropClose confirmClose="Discard your changes and close?">
      <div style={{ fontFamily: "'Satisfy',cursive", fontSize: 28, color: "#C8102E", textAlign: "center", marginBottom: 4 }}>
        {initial.id ? "Edit" : "Add a Can"}
      </div>
      <div style={{ width: 46, height: 3, background: "#C8102E", margin: "0 auto 20px", borderRadius: 2 }} />

      {/* Image — mobile-friendly: invisible input covers entire area */}
      <div
        onDragOver={e => { e.preventDefault(); setDrag(true); }}
        onDragLeave={() => setDrag(false)}
        onDrop={e => { e.preventDefault(); setDrag(false); handleFile(e.dataTransfer.files[0]); }}
        style={{ border: `2px dashed ${drag ? "#C8102E" : T.border}`, borderRadius: 12, padding: 14, textAlign: "center", cursor: "pointer", marginBottom: 6, background: drag ? "#C8102E08" : T.bgInput, transition: "all 0.2s", display: "flex", flexDirection: "column", alignItems: "center", gap: 6, position: "relative", overflow: "hidden", minHeight: 90 }}>
        <input ref={fileRef} type="file" accept="image/*,image/heic,image/heif" style={{ position: "absolute", inset: 0, opacity: 0, cursor: "pointer", width: "100%", height: "100%", zIndex: 2 }} onChange={e => handleFile(e.target.files[0])} />
        {uploading
          ? <><span style={{ fontSize: 26, animation: "spin 1s linear infinite", display: "inline-block" }}>⏳</span><p style={{ color: T.textFaint, fontFamily: "'Oswald',sans-serif", fontSize: 9 }}>UPLOADING…</p></>
          : image
            ? <img src={image} alt="preview" style={{ height: 80, borderRadius: 8, objectFit: "contain", position: "relative", zIndex: 1 }} />
            : <><span style={{ fontSize: 26 }}>📸</span><p style={{ color: T.textFaint, fontFamily: "'Oswald',sans-serif", fontSize: 9, letterSpacing: "0.1em" }}>TAP TO UPLOAD PHOTO</p></>}
      </div>
      {!image && !uploading && (
        <div style={{ display: "flex", gap: 8, marginBottom: 6 }}>
          <label style={{ flex: 1, padding: "8px", background: T.bgInput, border: `1.5px solid ${T.border}`, borderRadius: 8, color: T.textMuted, fontFamily: "'Oswald',sans-serif", fontSize: 10, letterSpacing: "0.1em", cursor: "pointer", textAlign: "center" }}>
            📷 CAMERA<input type="file" accept="image/*" capture="environment" style={{ display: "none" }} onChange={e => handleFile(e.target.files[0])} />
          </label>
          <label style={{ flex: 1, padding: "8px", background: T.bgInput, border: `1.5px solid ${T.border}`, borderRadius: 8, color: T.textMuted, fontFamily: "'Oswald',sans-serif", fontSize: 10, letterSpacing: "0.1em", cursor: "pointer", textAlign: "center" }}>
            🖼️ GALLERY<input type="file" accept="image/*,image/heic,image/heif" style={{ display: "none" }} onChange={e => handleFile(e.target.files[0])} />
          </label>
        </div>
      )}
      {image && !uploading && (
        <button onClick={() => fileRef.current.click()} style={{ width: "100%", marginBottom: 10, padding: "6px", background: "transparent", border: `1.5px solid ${T.border}`, borderRadius: 8, color: T.textMuted, fontFamily: "'Oswald',sans-serif", fontSize: 10, letterSpacing: "0.1em", cursor: "pointer" }}>
          ✂️ CHANGE & RE-CROP
        </button>
      )}
      {uploadErr && <p style={{ color: "#FF6B00", fontFamily: "'Oswald',sans-serif", fontSize: 9, marginBottom: 10, letterSpacing: "0.05em" }}>{uploadErr}</p>}

      <label style={{ fontFamily: "'Oswald',sans-serif", fontSize: 9, color: T.textMuted, letterSpacing: "0.15em", display: "block", marginBottom: 4 }}>CAN NAME</label>
      <input value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Fanta Orange 330ml"
        style={{ width: "100%", padding: "10px 13px", marginBottom: similarCans.length ? 8 : 12, background: T.bgInput, border: `2px solid ${similarCans.length ? "#FF6B00" : T.border}`, borderRadius: 9, color: T.text, fontFamily: "Georgia,serif", fontSize: 13 }} />
      <DuplicateWarning matches={similarCans} T={T} where={folder === "wishlist" ? "WISHLIST" : "COLLECTION"} />

      {extraFields.includes("note") && <>
        <label style={{ fontFamily: "'Oswald',sans-serif", fontSize: 9, color: T.textMuted, letterSpacing: "0.15em", display: "block", marginBottom: 4 }}>NOTE</label>
        <input value={note} onChange={e => setNote(e.target.value)} placeholder="Where to find it, etc."
          style={{ width: "100%", padding: "10px 13px", marginBottom: 12, background: T.bgInput, border: `2px solid ${T.border}`, borderRadius: 9, color: T.text, fontFamily: "Georgia,serif", fontSize: 13 }} />
      </>}

      <label style={{ fontFamily: "'Oswald',sans-serif", fontSize: 9, color: T.textMuted, letterSpacing: "0.15em", display: "block", marginBottom: 4 }}>COUNTRIES (optional)</label>
      <div style={{ marginBottom: 12 }}>
        <CountryInput value={countries} onChange={setCountries} T={T} />
      </div>

      <label style={{ fontFamily: "'Oswald',sans-serif", fontSize: 9, color: T.textMuted, letterSpacing: "0.15em", display: "block", marginBottom: 4 }}>TAGS</label>
      <div style={{ position: "relative", marginBottom: 8 }}>
        <div style={{ display: "flex", gap: 7 }}>
          <input value={tagInput} onChange={e => { setTagInput(e.target.value); getTagSuggestions(e.target.value); }}
            onKeyDown={e => { if (e.key === "Enter" || e.key === ",") { e.preventDefault(); addTag(); } if (e.key === "Escape") setTagSuggestions([]); if (e.key === "ArrowDown" && tagSuggestions.length > 0) { e.preventDefault(); addTag(tagSuggestions[0]); } }}
            onBlur={() => setTimeout(() => setTagSuggestions([]), 150)}
            placeholder="coca-cola, 330ml…"
            style={{ flex: 1, padding: "10px 13px", background: T.bgInput, border: `2px solid ${T.border}`, borderRadius: 9, color: T.text, fontFamily: "Georgia,serif", fontSize: 13 }} />
          <button onClick={() => addTag()} style={{ background: "#C8102E", border: "none", borderRadius: 9, padding: "0 16px", color: "#fff", cursor: "pointer", fontSize: 20, fontWeight: 700 }}>+</button>
        </div>
        {tagSuggestions.length > 0 && (
          <div style={{ position: "absolute", top: "100%", left: 0, right: 46, background: T.bgCard, border: `2px solid ${T.border}`, borderRadius: 10, zIndex: 50, overflow: "hidden", boxShadow: "0 8px 24px #00000044", marginTop: 2 }}>
            {tagSuggestions.map(t => (
              <div key={t} onMouseDown={() => addTag(t)}
                style={{ padding: "8px 12px", cursor: "pointer", fontFamily: "'Oswald',sans-serif", fontSize: 11, color: "#C8102E", letterSpacing: "0.06em", borderBottom: `1px solid ${T.border}`, transition: "background 0.1s" }}
                onMouseEnter={e => e.currentTarget.style.background = "#C8102E15"}
                onMouseLeave={e => e.currentTarget.style.background = "transparent"}>
                #{t}
              </div>
            ))}
          </div>
        )}
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 5, marginBottom: 18, minHeight: 26 }}>
        {tags.map(t => <TagPill key={t} tag={t} active T={T} onRemove={() => setTags(tags.filter(x => x !== t))} />)}
      </div>

      <label style={{ fontFamily: "'Oswald',sans-serif", fontSize: 9, color: T.textMuted, letterSpacing: "0.15em", display: "block", marginBottom: 6 }}>DATE ADDED</label>
      <div style={{ background: T.bgInput, border: `1.5px solid ${T.border}`, borderRadius: 10, padding: "10px 12px", marginBottom: 18 }}>
        <input type="date" value={dateVal} onChange={e => setDateVal(e.target.value)} disabled={dateUnknown}
          style={{ width: "100%", padding: "8px 10px", background: T.bgCard, border: `1.5px solid ${dateUnknown ? T.border : T.border}`, borderRadius: 8, color: dateUnknown ? T.textFaint : T.text, fontFamily: "Georgia,serif", fontSize: 13, marginBottom: 8, opacity: dateUnknown ? 0.4 : 1 }} />
        <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer", userSelect: "none" }}>
          <div onClick={() => setDateUnknown(d => !d)} style={{ width: 18, height: 18, borderRadius: 4, border: `2px solid ${dateUnknown ? "#C8102E" : T.border}`, background: dateUnknown ? "#C8102E" : "transparent", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0, fontSize: 11, color: "#fff", transition: "all 0.15s" }}>
            {dateUnknown ? "✓" : ""}
          </div>
          <span style={{ fontFamily: "'Oswald',sans-serif", fontSize: 10, color: T.textMuted, letterSpacing: "0.1em" }}>DATE UNKNOWN — got it before I started tracking</span>
        </label>
      </div>

      <button onClick={() => { if (name.trim()) onSave({ id: initial.id || Date.now().toString(), name: name.trim(), tags, image, avgColor, colorMethods, note, countries, dateUnknown, addedAt: dateUnknown ? (initial.addedAt || Date.now()) : new Date(dateVal).getTime() || Date.now() }); }}
        disabled={!name.trim()}
        style={{ width: "100%", padding: "13px", background: name.trim() ? "#C8102E" : T.border, border: "none", borderRadius: 11, color: name.trim() ? "#fff" : T.textFaint, fontFamily: "'Oswald',sans-serif", fontSize: 15, fontWeight: 700, letterSpacing: "0.15em", cursor: name.trim() ? "pointer" : "not-allowed", boxShadow: name.trim() ? "0 4px 16px #C8102E44" : "none", transition: "all 0.2s" }}>
        {initial.id ? "SAVE CHANGES" : "ADD TO VAULT"}
      </button>
    </ModalShell>
    </>
  );
}

// ─── DETAIL MODAL ─────────────────────────────────────────────────────────────

function DetailModal({ T, can, isAdmin, onDelete, onEdit, onClose, onDuplicate, customColors = {}, onCountryExpanded, onPrev, onNext }) {
  const color = getCanColor(can.tags, customColors);
  const [copied, setCopied] = useState(false);
  const isMobile = useIsMobile(760);

  // Auto-expand any 3-letter country codes in the array on open
  useEffect(() => {
    if (!can.countries?.length) return;
    const expanded = can.countries.map(c => resolveCountry(c)?.name || c);
    const changed = expanded.some((e, i) => e !== can.countries[i]);
    if (changed) onCountryExpanded?.({ ...can, countries: expanded });
  }, [can.id]);

  // Keyboard shortcuts: ←/→ browse to the previous/next can in the current
  // filtered list, E to edit, Delete to remove (admin only). Ignored while
  // typing anywhere (there's no text input in this view, but stay safe).
  useEffect(() => {
    const handler = (e) => {
      const tag = document.activeElement?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || document.activeElement?.isContentEditable) return;
      if (e.key === "ArrowLeft") { e.preventDefault(); onPrev?.(); }
      else if (e.key === "ArrowRight") { e.preventDefault(); onNext?.(); }
      else if (isAdmin && (e.key === "e" || e.key === "E")) { e.preventDefault(); onEdit?.(); }
      else if (isAdmin && e.key === "Delete") { e.preventDefault(); if (window.confirm(`Delete "${can.name}"? This can't be undone.`)) { onDelete(can.id); onClose(); } }
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [can.id, isAdmin, onPrev, onNext, onEdit, onDelete, onClose]);

  const resolvedCountries = can.countries?.map(c => resolveCountry(c)).filter(Boolean) || [];

  const shareUrl = `${window.location.origin}/?can=${can.id}`;
  const handleShare = () => {
    if (navigator.share) {
      navigator.share({ title: can.name, text: `Check out this can: ${can.name}`, url: shareUrl });
    } else {
      navigator.clipboard?.writeText(shareUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  const hasNav = !!(onPrev || onNext);
  const navBtn = (onClick, title, label, extra = {}) => (
    <button onClick={onClick} title={title} style={{ background: T.bgInput, border: `1.5px solid ${T.border}`, borderRadius: "50%", width: 34, height: 34, color: T.textMuted, cursor: "pointer", fontSize: 17, flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center", ...extra }}>{label}</button>
  );
  const btnBase = { background: T.bgInput, border: `2px solid ${T.border}`, borderRadius: 9, padding: "9px 16px", color: T.textMuted, fontFamily: "'Oswald',sans-serif", fontSize: 11, letterSpacing: "0.1em", cursor: "pointer" };
  const al = isMobile ? "center" : "left";
  const jc = isMobile ? "center" : "flex-start";

  const imageBlock = (
    <div style={{ flex: isMobile ? "none" : "1 1 54%", minWidth: 0, display: "flex", alignItems: "center", justifyContent: "center", gap: 10, position: "relative" }}>
      {hasNav && navBtn(onPrev, "Previous can (←)", "‹")}
      <div style={{ flex: isMobile ? "none" : 1, minWidth: 0, display: "flex", justifyContent: "center", filter: "drop-shadow(0 10px 22px #00000028)" }}>
        {can.image
          ? <img src={can.image} alt={can.name} style={isMobile
              ? { width: "auto", maxWidth: "min(300px, 62vw)", height: "auto", maxHeight: "48vh", objectFit: "contain", borderRadius: 10 }
              : { width: "auto", maxWidth: "100%", height: "min(74vh, 800px)", objectFit: "contain", borderRadius: 12 }} />
          : <div style={{ width: isMobile ? "min(220px, 55vw)" : "min(340px, 100%)", aspectRatio: "1/1.6" }}><CanSvg color={color} name={can.name} /></div>}
      </div>
      {hasNav && navBtn(onNext, "Next can (→)", "›")}
    </div>
  );

  const infoBlock = (
    <div style={{ flex: isMobile ? "none" : "1 1 46%", minWidth: 0, display: "flex", flexDirection: "column", justifyContent: "center", textAlign: al, paddingTop: isMobile ? 0 : 24 }}>
      <div style={{ alignSelf: isMobile ? "center" : "flex-start", background: "#C8102E", color: "#fff", fontFamily: "'Fjalla One',sans-serif", fontWeight: 400, letterSpacing: "0.04em", fontSize: isMobile ? 26 : 30, lineHeight: 1.15, padding: "6px 22px", borderRadius: isMobile ? 999 : 26, marginBottom: 10, boxShadow: "0 4px 14px #C8102E55" }}>{can.name}</div>
      <p style={{ fontFamily: "'Oswald',sans-serif", color: T.textFaint, fontSize: 10, letterSpacing: "0.15em", marginBottom: 12 }}>
        {can.dateUnknown ? "📅 DATE UNKNOWN" : `ADDED ${fmtDate(can.addedAt)}`}
      </p>
      {resolvedCountries.length > 0 && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, justifyContent: jc, marginBottom: 12 }}>
          {resolvedCountries.map((rc, i) => (
            <span key={i} style={{ display: "inline-flex", alignItems: "center", fontFamily: "Georgia,serif", fontSize: 13, color: T.textMuted }}>
              <FlagImg iso2={rc.iso2} name={rc.name} />{rc.name}
            </span>
          ))}
        </div>
      )}
      {can.note && <p style={{ fontFamily: "Georgia,serif", color: T.textMuted, fontSize: 13, fontStyle: "italic", marginBottom: 14, padding: "8px 16px", background: T.bgInput, borderRadius: 8, border: `1px solid ${T.border}` }}>"{can.note}"</p>}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 5, justifyContent: jc, marginBottom: 18 }}>
        {can.tags.map(t => <TagPill key={t} tag={t} T={T} />)}
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 16 }}>
        <div style={{ flex: 1, height: 1, background: T.border }} /><span style={{ color: "#C8102E" }}>★</span><div style={{ flex: 1, height: 1, background: T.border }} />
      </div>

      {/* Share — always visible */}
      <div style={{ display: "flex", justifyContent: jc, marginBottom: isAdmin ? 10 : 0 }}>
        <button onClick={handleShare} style={{ ...btnBase, padding: "9px 20px", color: copied ? "#22C55E" : T.textMuted, transition: "color 0.2s" }}>
          {copied ? "✅ LINK COPIED!" : "🔗 SHARE CAN"}
        </button>
      </div>

      {isAdmin && (
        <div style={{ display: "flex", gap: 8, justifyContent: jc, flexWrap: "wrap" }}>
          <button onClick={onEdit} style={btnBase}>EDIT</button>
          <button onClick={() => onDuplicate(can)} style={btnBase}>📋 COPY</button>
          <button onClick={() => { onDelete(can.id); onClose(); }} style={{ ...btnBase, background: "transparent", border: "2px solid #C8102E66", color: "#C8102E" }}>REMOVE</button>
        </div>
      )}
      {isAdmin && <p style={{ fontFamily: "'Oswald',sans-serif", fontSize: 8, color: T.textFaint, letterSpacing: "0.08em", marginTop: 10 }}>← → BROWSE · E EDIT · DELETE REMOVE</p>}
    </div>
  );

  return (
    <ModalShell onClose={onClose} T={T} maxWidth={isMobile ? "min(780px, 95vw)" : "min(1180px, 96vw)"} padding={isMobile ? "36px 20px 28px" : "28px 32px"}>
      <div style={{ display: "flex", flexDirection: isMobile ? "column" : "row", alignItems: isMobile ? "stretch" : "center", gap: isMobile ? 16 : 36 }}>
        {imageBlock}
        {infoBlock}
      </div>
    </ModalShell>
  );
}

// ─── LOGIN MODAL ──────────────────────────────────────────────────────────────

function LoginModal({ T, onLogin, onClose }) {
  const [pw, setPw] = useState(""); const [err, setErr] = useState("");
  const go = () => { const role = checkPw(pw); if (role) onLogin(role); else setErr("Incorrect password. Please try again."); };
  return (
    <ModalShell onClose={onClose} T={T}>
      <div style={{ textAlign: "center" }}>
        <div style={{ fontFamily: "'Satisfy',cursive", fontSize: 38, color: "#C8102E", marginBottom: 2 }}>Welcome!</div>
        <p style={{ fontFamily: "'Oswald',sans-serif", color: T.textMuted, letterSpacing: "0.15em", fontSize: 9, marginBottom: 6 }}>COLLECTOR ACCESS ONLY</p>
        <div style={{ width: 46, height: 3, background: "#C8102E", margin: "0 auto 20px", borderRadius: 2 }} />
        <input type="password" value={pw} autoFocus onChange={e => { setPw(e.target.value); setErr(""); }} onKeyDown={e => e.key === "Enter" && go()} placeholder="Enter password…"
          style={{ width: "100%", padding: "12px 14px", marginBottom: 8, background: T.bgInput, border: `2px solid ${err ? "#C8102E" : T.border}`, borderRadius: 9, color: T.text, fontFamily: "Georgia,serif", fontSize: 14, textAlign: "center" }} />
        {err && <p style={{ color: "#C8102E", fontFamily: "'Oswald',sans-serif", fontSize: 10, letterSpacing: "0.05em", marginBottom: 8 }}>{err}</p>}
        <button onClick={go} style={{ width: "100%", padding: "12px", background: "#C8102E", border: "none", borderRadius: 9, color: "#fff", fontFamily: "'Oswald',sans-serif", fontSize: 15, fontWeight: 700, letterSpacing: "0.15em", cursor: "pointer", boxShadow: "0 4px 16px #C8102E44" }}>SIGN IN</button>
        <p style={{ fontFamily: "Georgia,serif", color: T.textFaint, fontSize: 10, fontStyle: "italic", marginTop: 16 }}>Collectors only 🥤</p>
      </div>
    </ModalShell>
  );
}

// Deletes a file from Vercel Blob via the API route
async function deleteFromBlob(url) {
  if (!url || !url.startsWith("http") || url.startsWith("data:")) return;
  try {
    const res = await fetch("/api/delete", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-canvault-auth": atob(_PH) },
      body: JSON.stringify({ url }),
    });
    if (!res.ok) console.error("Blob delete failed:", await res.text());
  } catch (e) { console.error("Blob delete error:", e); }
}

// ─── BULK UPLOAD MODAL ────────────────────────────────────────────────────────

function BulkUploadModal({ T, onSave, onDelete, onClose, folder = "collection", allTags = [], existingCans = [] }) {
  const [queue, setQueue] = useState([]);
  const [tagInput, setTagInput] = useState("");
  const [tagSuggestions, setTagSuggestions] = useState([]);
  const [sharedTags, setSharedTags] = useState([]);
  const [sharedCountries, setSharedCountries] = useState([]);
  const [sharedDateUnknown, setSharedDateUnknown] = useState(false);
  const [sharedDate, setSharedDate] = useState("");
  const [cropIdx, setCropIdx] = useState(null); // index of item being manually recropped (only set on explicit click)
  const [perTagInput, setPerTagInput] = useState({}); // {idx: inputValue}
  const [perTagSuggestions, setPerTagSuggestions] = useState({}); // {idx: [tag,...]}
  const [perItemDates, setPerItemDates] = useState({}); // {idx: {date,dateUnknown}}
  const fileRef = useRef();

  const handleFiles = async (files) => {
    const items = Array.from(files).map(f => ({
      file: f,
      previewUrl: URL.createObjectURL(f),
      croppedFile: null, // set after auto-crop or manual recrop
      croppedUrl: null,
      autoCropped: false,
      name: f.name.replace(/\.[^.]+$/, "").replace(/[_-]/g, " "),
      tags: [...sharedTags],
      countries: [...sharedCountries],
      dateUnknown: sharedDateUnknown,
      date: sharedDate,
      uploading: false, done: false, url: null, err: null,
    }));
    setQueue(items);
    // Silently auto-crop every PNG to its non-transparent bounds — no dialog shown.
    // Manual recropping is only ever triggered by the user explicitly clicking the ✂️ button.
    // Guard: this runs async per-item, so if the user manually crops (or this same
    // auto-crop already landed) before it resolves, do NOT overwrite that newer result —
    // otherwise the stale auto-crop result stomps the manual crop the user just made.
    items.forEach((item, idx) => {
      autoCropToOpaqueBounds(item.file).then(cropped => {
        if (cropped !== item.file) {
          const url = URL.createObjectURL(cropped);
          setQueue(q => q.map((it, i) => {
            if (i !== idx) return it;
            if (it.croppedFile) return it; // already cropped (manually or by a prior auto-crop) — don't clobber
            return { ...it, croppedFile: cropped, croppedUrl: url, autoCropped: true };
          }));
        }
      });
    });
  };

  // Google-style ranking: tags starting with the query come first, then tags
  // that merely contain it elsewhere — both alphabetical within their group.
  const rankTagMatches = (q, exclude = []) => {
    const low = q.toLowerCase();
    const starts = [], contains = [];
    for (const t of allTags) {
      if (exclude.includes(t)) continue;
      if (t.startsWith(low)) starts.push(t);
      else if (t.includes(low)) contains.push(t);
    }
    return [...starts.sort(), ...contains.sort()].slice(0, 6);
  };

  const getTagSuggestions = (q) => {
    if (!q.trim()) return setTagSuggestions([]);
    setTagSuggestions(rankTagMatches(q, sharedTags));
  };

  const getItemTagSuggestions = (i, q) => {
    if (!q.trim()) return setPerTagSuggestions(p => ({ ...p, [i]: [] }));
    const item = queue[i];
    setPerTagSuggestions(p => ({ ...p, [i]: rankTagMatches(q, item ? item.tags : []) }));
  };

  const addSharedTag = (val) => {
    const t = (val || tagInput).trim().toLowerCase().replace(/\s+/g, "-");
    if (!t) return;
    if (!sharedTags.includes(t)) setSharedTags(p => [...p, t]);
    // also add to all items not yet uploaded
    setQueue(q => q.map(item => item.done ? item : { ...item, tags: item.tags.includes(t) ? item.tags : [...item.tags, t] }));
    setTagInput(""); setTagSuggestions([]);
  };

  const addItemTag = (i, val) => {
    const raw = (val !== undefined ? val : (perTagInput[i] || "")).trim().toLowerCase().replace(/\s+/g, "-");
    if (!raw) return;
    setQueue(q => q.map((item, idx) => idx === i && !item.tags.includes(raw) ? { ...item, tags: [...item.tags, raw] } : item));
    setPerTagInput(p => ({ ...p, [i]: "" }));
    setPerTagSuggestions(p => ({ ...p, [i]: [] }));
  };

  const updateItem = (i, patch) => setQueue(q => q.map((item, idx) => idx === i ? { ...item, ...patch } : item));

  // Remove one photo from the queue before it's uploaded. Reindexes the
  // per-index state maps (tag input/suggestions, per-item dates) so they stay
  // aligned with the shifted queue array.
  const removeItem = (i) => {
    setQueue(q => q.filter((_, idx) => idx !== i));
    const reindex = (obj) => {
      const next = {};
      Object.keys(obj).forEach(k => {
        const idx = Number(k);
        if (idx < i) next[idx] = obj[k];
        else if (idx > i) next[idx - 1] = obj[k];
        // idx === i is dropped
      });
      return next;
    };
    setPerTagInput(reindex);
    setPerTagSuggestions(reindex);
    setPerItemDates(reindex);
  };

  const handleCropped = (i, croppedFile) => {
    const url = URL.createObjectURL(croppedFile);
    updateItem(i, { croppedFile, croppedUrl: url, autoCropped: false });
    setCropIdx(null);
  };

  const uploadAll = async () => {
    for (let i = 0; i < queue.length; i++) {
      const item = queue[i];
      if (item.done) continue;
      updateItem(i, { uploading: true, err: null });
      try {
        const src = item.croppedFile || item.file;
        const compressed = await compressCanPhoto(src);
        const colorMethods = await computeAllColorMethods(compressed);
        const avgColor = colorMethods ? colorMethods[getActiveColorMethodId()] || null : null;
        const res = await fetch("/api/upload", {
          method: "POST",
          headers: { "Content-Type": "image/jpeg", "x-filename": `${folder}/${Date.now()}.jpg`, "x-canvault-auth": atob(_PH) },
          body: compressed,
        });
        if (!res.ok) throw new Error(`${res.status}`);
        const { url } = await res.json();
        const canId = `${Date.now()}-${i}`;
        const pd = perItemDates[i] || {};
        const iDate = pd.date !== undefined ? pd.date : item.date;
        const iUnknown = pd.dateUnknown !== undefined ? pd.dateUnknown : item.dateUnknown;
        await onSave({ id: canId, name: item.name.trim() || `Can ${i + 1}`, tags: item.tags, countries: item.countries || [], dateUnknown: iUnknown || false, image: url, avgColor, colorMethods, addedAt: iUnknown ? Date.now() : (iDate ? new Date(iDate).getTime() || Date.now() : Date.now()) });
        updateItem(i, { uploading: false, done: true, url, canId });
      } catch (err) {
        updateItem(i, { uploading: false, err: err.message });
      }
    }
  };

  const allDone = queue.length > 0 && queue.every(i => i.done);
  const anyUploading = queue.some(i => i.uploading);
  const doneCount = queue.filter(i => i.done).length;

  // Show CropModal fullscreen when cropping a bulk item
  if (cropIdx !== null && queue[cropIdx]) {
    return (
      <CropModal
        src={queue[cropIdx].croppedUrl || queue[cropIdx].previewUrl}
        T={T}
        quality={0.92}
        targetKB={150}
        originalFile={queue[cropIdx].croppedFile || queue[cropIdx].file}
        onCrop={f => handleCropped(cropIdx, f)}
        onCancel={() => setCropIdx(null)}
      />
    );
  }

  return (
    <ModalShell onClose={onClose} T={T} preventBackdropClose confirmClose="Discard this bulk upload and close?">
      <div style={{ fontFamily: "'Satisfy',cursive", fontSize: 26, color: "#C8102E", textAlign: "center", marginBottom: 4 }}>Bulk Upload</div>
      <div style={{ width: 46, height: 3, background: "#C8102E", margin: "0 auto 14px", borderRadius: 2 }} />

      {/* Shared controls — tags, country, date */}
      <div style={{ marginBottom: 12, padding: "10px 12px", background: T.bgInput, border: `1.5px solid ${T.border}`, borderRadius: 10 }}>
        <p style={{ fontFamily: "'Oswald',sans-serif", fontSize: 8, color: T.textMuted, letterSpacing: "0.2em", marginBottom: 6 }}>SHARED — applied to every can</p>

        {/* Tags */}
        <p style={{ fontFamily: "'Oswald',sans-serif", fontSize: 7, color: T.textMuted, letterSpacing: "0.15em", marginBottom: 4 }}>TAGS</p>
        <div style={{ position: "relative", marginBottom: 6 }}>
          <div style={{ display: "flex", gap: 6 }}>
            <input value={tagInput}
              onChange={e => { setTagInput(e.target.value); getTagSuggestions(e.target.value); }}
              onKeyDown={e => { if (e.key === "Enter" || e.key === ",") { e.preventDefault(); addSharedTag(); } if (e.key === "Escape") setTagSuggestions([]); if (e.key === "ArrowDown" && tagSuggestions.length > 0) { e.preventDefault(); addSharedTag(tagSuggestions[0]); } }}
              onBlur={() => setTimeout(() => setTagSuggestions([]), 150)}
              placeholder="330ml, limited…"
              style={{ flex: 1, padding: "7px 10px", background: T.bgCard, border: `1.5px solid ${T.border}`, borderRadius: 7, color: T.text, fontFamily: "Georgia,serif", fontSize: 12 }} />
            <button onClick={() => addSharedTag()} style={{ background: "#C8102E", border: "none", borderRadius: 7, padding: "0 12px", color: "#fff", cursor: "pointer", fontSize: 16, fontWeight: 700 }}>+</button>
          </div>
          {tagSuggestions.length > 0 && (
            <div style={{ position: "absolute", top: "100%", left: 0, right: 46, background: T.bgCard, border: `2px solid ${T.border}`, borderRadius: 8, zIndex: 50, overflow: "hidden", boxShadow: "0 8px 24px #00000044" }}>
              {tagSuggestions.map(t => (
                <div key={t} onMouseDown={() => addSharedTag(t)}
                  style={{ padding: "7px 12px", cursor: "pointer", fontFamily: "Georgia,serif", fontSize: 12, color: T.text, borderBottom: `1px solid ${T.border}` }}
                  onMouseEnter={e => e.currentTarget.style.background = "#C8102E22"}
                  onMouseLeave={e => e.currentTarget.style.background = "transparent"}>
                  #{t}
                </div>
              ))}
            </div>
          )}
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 4, minHeight: 16, marginBottom: 10 }}>
          {sharedTags.map(t => <TagPill key={t} tag={t} active T={T} onRemove={() => setSharedTags(p => p.filter(x => x !== t))} />)}
        </div>

        {/* Country */}
        <p style={{ fontFamily: "'Oswald',sans-serif", fontSize: 7, color: T.textMuted, letterSpacing: "0.15em", marginBottom: 4 }}>COUNTRY</p>
        <CountryInput
          value={sharedCountries}
          onChange={next => {
            const added = next.find(c => !sharedCountries.includes(c));
            const removed = sharedCountries.find(c => !next.includes(c));
            setSharedCountries(next);
            if (added) setQueue(q => q.map(item => item.done ? item : { ...item, countries: item.countries.includes(added) ? item.countries : [...item.countries, added] }));
            if (removed) setQueue(q => q.map(item => ({ ...item, countries: item.countries.filter(c => c !== removed) })));
          }}
          T={T}
          placeholder="Czech Republic, Germany…"
        />

        {/* Date */}
        <p style={{ fontFamily: "'Oswald',sans-serif", fontSize: 7, color: T.textMuted, letterSpacing: "0.15em", marginBottom: 4 }}>DATE ADDED</p>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <label style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer", fontFamily: "'Oswald',sans-serif", fontSize: 10, color: T.text, letterSpacing: "0.08em" }}>
            <input type="checkbox" checked={sharedDateUnknown} onChange={e => { setSharedDateUnknown(e.target.checked); setQueue(q => q.map(item => item.done ? item : { ...item, dateUnknown: e.target.checked })); }}
              style={{ accentColor: "#C8102E", width: 14, height: 14 }} />
            UNKNOWN DATE
          </label>
          {!sharedDateUnknown && (
            <input type="date" value={sharedDate} onChange={e => { setSharedDate(e.target.value); setQueue(q => q.map(item => item.done ? item : { ...item, date: e.target.value })); }}
              style={{ flex: 1, padding: "6px 9px", background: T.bgCard, border: `1.5px solid ${T.border}`, borderRadius: 7, color: T.text, fontFamily: "Georgia,serif", fontSize: 12 }} />
          )}
        </div>
      </div>

      {queue.length === 0 ? (
        <label style={{ display: "block", padding: "24px 20px", background: T.bgInput, border: `2px dashed ${T.border}`, borderRadius: 12, textAlign: "center", cursor: "pointer" }}>
          <input ref={fileRef} type="file" accept="image/*" multiple style={{ display: "none" }} onChange={e => handleFiles(e.target.files)} />
          <div style={{ fontSize: 36, marginBottom: 8 }}>📷</div>
          <p style={{ fontFamily: "'Oswald',sans-serif", fontSize: 10, color: T.textMuted, letterSpacing: "0.12em" }}>TAP TO SELECT MULTIPLE PHOTOS</p>
        </label>
      ) : (
        <>
          {/* Progress bar */}
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
            <span style={{ fontFamily: "'Oswald',sans-serif", fontSize: 9, color: T.textMuted, letterSpacing: "0.1em" }}>{doneCount} / {queue.length} UPLOADED</span>
            {allDone && <span style={{ fontFamily: "'Oswald',sans-serif", fontSize: 9, color: "#22C55E" }}>✅ ALL DONE!</span>}
          </div>
          <div style={{ height: 4, background: T.border, borderRadius: 2, marginBottom: 12, overflow: "hidden" }}>
            <div style={{ height: "100%", background: "#C8102E", borderRadius: 2, width: `${(doneCount / queue.length) * 100}%`, transition: "width 0.4s" }} />
          </div>

          {/* Queue */}
          <div style={{ maxHeight: "52vh", overflowY: "auto", display: "flex", flexDirection: "column", gap: 10, marginBottom: 12 }}>
            {queue.map((item, i) => (
              <div key={i} style={{ background: item.done ? "#22C55E0a" : T.bgInput, border: `1.5px solid ${item.done ? "#22C55E44" : item.err ? "#FF444466" : T.border}`, borderRadius: 10, padding: 10 }}>
                <div style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
                  {/* Thumbnail + crop button */}
                  <div style={{ position: "relative", flexShrink: 0 }}>
                    <img
                      src={item.croppedUrl || item.previewUrl}
                      alt=""
                      style={{ width: 120, height: 165, objectFit: "cover", borderRadius: 7, display: "block", border: item.croppedUrl ? "2px solid #C8102E" : `1px solid ${T.border}` }}
                    />
                    {item.autoCropped && !item.done && (
                      <div title="Auto-cropped to opaque bounds" style={{ position: "absolute", top: 2, left: 2, background: "#22C55Ecc", borderRadius: 4, padding: "1px 5px", color: "#fff", fontSize: 9, fontFamily: "'Oswald',sans-serif" }}>AUTO</div>
                    )}
                    {!item.done && !item.uploading && (
                      <button
                        onClick={() => setCropIdx(i)}
                        title="Crop this photo"
                        style={{ position: "absolute", bottom: 2, right: 2, background: "#C8102Ecc", border: "none", borderRadius: 4, padding: "2px 5px", color: "#fff", fontSize: 10, cursor: "pointer", lineHeight: 1 }}
                      >✂️</button>
                    )}
                  </div>

                  {/* Name + status */}
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <input
                      value={item.name}
                      onChange={e => updateItem(i, { name: e.target.value })}
                      disabled={item.done || item.uploading}
                      style={{ width: "100%", maxWidth: 200, padding: "6px 9px", marginBottom: 6, background: item.done ? "transparent" : T.bgCard, border: `1.5px solid ${T.border}`, borderRadius: 7, color: T.text, fontFamily: "Georgia,serif", fontSize: 12 }}
                    />
                    {!item.done && !item.uploading && (
                      <DuplicateWarning compact T={T} matches={findSimilarCans(
                        { id: `q${i}`, name: item.name, tags: item.tags, countries: item.countries },
                        [...existingCans, ...queue.map((q, qi) => ({ id: `q${qi}`, name: q.name, tags: q.tags, countries: q.countries, image: q.croppedUrl || q.previewUrl })).slice(0, i)]
                      )} />
                    )}
                    {/* Per-item tags */}
                    {!item.done && (
                      <div style={{ position: "relative", marginBottom: 5 }}>
                        <div style={{ display: "flex", gap: 5 }}>
                          <input
                            value={perTagInput[i] || ""}
                            onChange={e => { setPerTagInput(p => ({ ...p, [i]: e.target.value })); getItemTagSuggestions(i, e.target.value); }}
                            onKeyDown={e => {
                              if (e.key === "Enter" || e.key === ",") { e.preventDefault(); addItemTag(i); }
                              if (e.key === "Escape") setPerTagSuggestions(p => ({ ...p, [i]: [] }));
                              if (e.key === "ArrowDown" && (perTagSuggestions[i] || []).length > 0) { e.preventDefault(); addItemTag(i, perTagSuggestions[i][0]); }
                            }}
                            onBlur={() => setTimeout(() => setPerTagSuggestions(p => ({ ...p, [i]: [] })), 150)}
                            placeholder="add tag…"
                            style={{ flex: 1, padding: "4px 8px", background: T.bgCard, border: `1.5px solid ${T.border}`, borderRadius: 6, color: T.text, fontFamily: "Georgia,serif", fontSize: 11 }}
                          />
                          <button onClick={() => addItemTag(i)} style={{ background: "#C8102E", border: "none", borderRadius: 6, padding: "0 10px", color: "#fff", cursor: "pointer", fontSize: 14, fontWeight: 700 }}>+</button>
                        </div>
                        {(perTagSuggestions[i] || []).length > 0 && (
                          <div style={{ position: "absolute", top: "100%", left: 0, right: 30, background: T.bgCard, border: `1.5px solid ${T.border}`, borderRadius: 7, zIndex: 50, overflow: "hidden", boxShadow: "0 6px 18px #00000044", marginTop: 2 }}>
                            {perTagSuggestions[i].map(t => (
                              <div key={t} onMouseDown={() => addItemTag(i, t)}
                                style={{ padding: "5px 9px", cursor: "pointer", fontFamily: "Georgia,serif", fontSize: 11, color: T.text, borderBottom: `1px solid ${T.border}` }}
                                onMouseEnter={e => e.currentTarget.style.background = "#C8102E22"}
                                onMouseLeave={e => e.currentTarget.style.background = "transparent"}>
                                #{t}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 3, marginBottom: 5 }}>
                      {item.tags.map(t => (
                        <TagPill key={t} tag={t} T={T} onRemove={item.done ? null : () => updateItem(i, { tags: item.tags.filter(x => x !== t) })} />
                      ))}
                    </div>
                    {/* Per-item date */}
                    {!item.done && (() => {
                      const pd = perItemDates[i] || {};
                      const isUnknown = pd.dateUnknown !== undefined ? pd.dateUnknown : item.dateUnknown;
                      const dateVal = pd.date !== undefined ? pd.date : item.date;
                      return (
                        <div style={{ marginTop: 4, padding: "5px 8px", background: T.bgCard, border: `1px solid ${T.border}`, borderRadius: 6 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                            <label style={{ display: "flex", alignItems: "center", gap: 4, cursor: "pointer", fontFamily: "'Oswald',sans-serif", fontSize: 9, color: T.textMuted, letterSpacing: "0.08em", flexShrink: 0 }}>
                              <input type="checkbox" checked={isUnknown}
                                onChange={e => setPerItemDates(p => ({ ...p, [i]: { ...p[i], dateUnknown: e.target.checked } }))}
                                style={{ accentColor: "#C8102E", width: 12, height: 12 }} />
                              UNKNOWN
                            </label>
                            {!isUnknown && (
                              <input type="date" value={dateVal || ""}
                                onChange={e => setPerItemDates(p => ({ ...p, [i]: { ...p[i], date: e.target.value, dateUnknown: false } }))}
                                style={{ flex: 1, minWidth: 120, padding: "3px 7px", background: T.bgInput, border: `1.5px solid ${T.border}`, borderRadius: 5, color: T.text, fontFamily: "Georgia,serif", fontSize: 11 }}
                              />
                            )}
                            {!isUnknown && dateVal && (
                              <button
                                onClick={() => {
                                  setSharedDate(dateVal);
                                  setQueue(q => q.map(it => it.done ? it : { ...it, date: dateVal, dateUnknown: false }));
                                  setPerItemDates({});
                                }}
                                title="Apply this date to all cans"
                                style={{ background: "none", border: "none", color: "#C8102E", fontFamily: "'Oswald',sans-serif", fontSize: 8, cursor: "pointer", textDecoration: "underline", letterSpacing: "0.08em", flexShrink: 0, padding: 0 }}>
                                APPLY TO ALL
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })()}
                    {item.err && <p style={{ color: "#FF4444", fontFamily: "'Oswald',sans-serif", fontSize: 9, marginTop: 4 }}>❌ {item.err}</p>}
                  </div>

                  {/* Status icon + remove-from-queue */}
                  <div style={{ flexShrink: 0, display: "flex", flexDirection: "column", alignItems: "center", gap: 8 }}>
                    <span style={{ fontSize: 18 }}>
                      {item.uploading ? <span style={{ animation: "spin 1s linear infinite", display: "inline-block" }}>⏳</span>
                        : item.done ? "✅" : item.err ? "❌" : "⏸️"}
                    </span>
                    {!item.uploading && !anyUploading && (
                      <button
                        onClick={async () => {
                          if (item.done) {
                            if (!onDelete || !item.canId) return;
                            if (!window.confirm(`Delete "${item.name || "this can"}" from your collection?`)) return;
                            await onDelete(item.canId);
                          } else if (!window.confirm(`Remove "${item.name || "this photo"}" from the upload queue?`)) return;
                          removeItem(i);
                        }}
                        title={item.done ? "Delete this can from the collection" : "Remove from queue"}
                        style={{ background: "transparent", border: `1.5px solid #C8102E66`, borderRadius: 6, padding: "2px 6px", color: "#C8102E", fontSize: 11, cursor: "pointer", lineHeight: 1.4 }}
                      >🗑</button>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>

          {!anyUploading && !allDone && (
            <button onClick={uploadAll} style={{ width: "100%", padding: "13px", background: "#C8102E", border: "none", borderRadius: 11, color: "#fff", fontFamily: "'Oswald',sans-serif", fontSize: 14, fontWeight: 700, letterSpacing: "0.15em", cursor: "pointer", boxShadow: "0 4px 16px #C8102E44" }}>
              ⬆️ UPLOAD {queue.length - doneCount} CANS
            </button>
          )}
          {allDone && (
            <button onClick={onClose} style={{ width: "100%", padding: "13px", background: "#22C55E", border: "none", borderRadius: 11, color: "#fff", fontFamily: "'Oswald',sans-serif", fontSize: 14, fontWeight: 700, letterSpacing: "0.15em", cursor: "pointer" }}>
              ✅ DONE — CLOSE
            </button>
          )}
        </>
      )}
    </ModalShell>
  );
}

// ─── BULK TAG MODAL ───────────────────────────────────────────────────────────

function BulkTagModal({ T, cans, onSave, onClose }) {
  const [selected, setSelected] = useState(new Set());
  const [tagInput, setTagInput] = useState("");
  const [tagSuggestions, setTagSuggestions] = useState([]);
  const [applyTags, setApplyTags] = useState([]);
  const [removeTags, setRemoveTags] = useState([]);
  const [applyCountries, setApplyCountries] = useState([]);
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState(false);
  const [filterTags, setFilterTags] = useState([]); // tags used to filter visible cans

  const allTags = [...new Set(cans.flatMap(c => c.tags))].sort();

  // Cans visible in the selector (filtered by filterTags)
  const visibleCans = filterTags.length > 0
    ? cans.filter(c => filterTags.every(ft => c.tags.includes(ft)))
    : cans;

  const toggleCan = (id) => setSelected(s => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const toggleAll = () => {
    const visibleIds = visibleCans.map(c => c.id);
    const allVisibleSelected = visibleIds.every(id => selected.has(id));
    setSelected(s => {
      const n = new Set(s);
      if (allVisibleSelected) visibleIds.forEach(id => n.delete(id));
      else visibleIds.forEach(id => n.add(id));
      return n;
    });
  };

  // Google-style ranking: prefix matches first, then anywhere-matches, both alphabetical.
  const getTagSuggestions = (q) => {
    if (!q.trim()) return setTagSuggestions([]);
    const low = q.toLowerCase();
    const starts = [], contains = [];
    for (const t of allTags) {
      if (applyTags.includes(t)) continue;
      if (t.startsWith(low)) starts.push(t);
      else if (t.includes(low)) contains.push(t);
    }
    setTagSuggestions([...starts.sort(), ...contains.sort()].slice(0, 6));
  };

  const addApplyTag = (val) => {
    const t = (val !== undefined ? val : tagInput).trim().toLowerCase().replace(/\s+/g, "-");
    if (t && !applyTags.includes(t)) setApplyTags(p => [...p, t]);
    setTagInput(""); setTagSuggestions([]);
  };

  const toggleFilterTag = (t) => setFilterTags(p => p.includes(t) ? p.filter(x => x !== t) : [...p, t]);

  const hasChanges = applyTags.length > 0 || removeTags.length > 0 || applyCountries.length > 0;

  const handleSave = async () => {
    if (selected.size === 0) return;
    setSaving(true);
    const updated = cans.map(c => {
      if (!selected.has(c.id)) return c;
      let tags = [...c.tags];
      applyTags.forEach(t => { if (!tags.includes(t)) tags.push(t); });
      removeTags.forEach(t => { tags = tags.filter(x => x !== t); });
      let countries = [...(c.countries || [])];
      applyCountries.forEach(cn => { if (!countries.includes(cn)) countries.push(cn); });
      return { ...c, tags, countries };
    });
    await onSave(updated.filter(c => selected.has(c.id)));
    setSaving(false);
    setDone(true);
  };

  const allVisibleSelected = visibleCans.length > 0 && visibleCans.every(c => selected.has(c.id));

  return (
    <ModalShell onClose={onClose} T={T}>
      <div style={{ fontFamily: "'Satisfy',cursive", fontSize: 26, color: "#C8102E", textAlign: "center", marginBottom: 4 }}>Bulk Edit</div>
      <div style={{ width: 46, height: 3, background: "#C8102E", margin: "0 auto 14px", borderRadius: 2 }} />

      {done ? (
        <div style={{ textAlign: "center", padding: "20px 0" }}>
          <div style={{ fontSize: 40, marginBottom: 10 }}>✅</div>
          <p style={{ fontFamily: "'Oswald',sans-serif", fontSize: 13, color: "#22C55E", letterSpacing: "0.1em" }}>UPDATED {selected.size} CANS</p>
          <button onClick={onClose} style={{ marginTop: 16, padding: "10px 28px", background: "#C8102E", border: "none", borderRadius: 10, color: "#fff", fontFamily: "'Oswald',sans-serif", fontSize: 13, fontWeight: 700, letterSpacing: "0.1em", cursor: "pointer" }}>DONE</button>
        </div>
      ) : (
        <>
          {/* Tags to add */}
          <div style={{ marginBottom: 10, padding: "10px 12px", background: T.bgInput, border: `1.5px solid ${T.border}`, borderRadius: 10 }}>
            <p style={{ fontFamily: "'Oswald',sans-serif", fontSize: 8, color: "#22C55E", letterSpacing: "0.2em", marginBottom: 6 }}>+ TAGS TO ADD</p>
            <div style={{ position: "relative", marginBottom: 6 }}>
              <div style={{ display: "flex", gap: 6 }}>
                <input value={tagInput}
                  onChange={e => { setTagInput(e.target.value); getTagSuggestions(e.target.value); }}
                  onKeyDown={e => {
                    if (e.key === "Enter" || e.key === ",") { e.preventDefault(); addApplyTag(); }
                    if (e.key === "Escape") setTagSuggestions([]);
                    if (e.key === "ArrowDown" && tagSuggestions.length > 0) { e.preventDefault(); addApplyTag(tagSuggestions[0]); }
                  }}
                  onBlur={() => setTimeout(() => setTagSuggestions([]), 150)}
                  placeholder="tag to add to selected cans…"
                  style={{ flex: 1, padding: "7px 10px", background: T.bgCard, border: `1.5px solid ${T.border}`, borderRadius: 7, color: T.text, fontFamily: "Georgia,serif", fontSize: 12 }} />
                <button onClick={() => addApplyTag()} style={{ background: "#22C55E", border: "none", borderRadius: 7, padding: "0 12px", color: "#fff", cursor: "pointer", fontSize: 16, fontWeight: 700 }}>+</button>
              </div>
              {tagSuggestions.length > 0 && (
                <div style={{ position: "absolute", top: "100%", left: 0, right: 42, background: T.bgCard, border: `2px solid ${T.border}`, borderRadius: 8, zIndex: 50, overflow: "hidden", boxShadow: "0 8px 24px #00000044" }}>
                  {tagSuggestions.map(t => (
                    <div key={t} onMouseDown={() => addApplyTag(t)}
                      style={{ padding: "7px 12px", cursor: "pointer", fontFamily: "Georgia,serif", fontSize: 12, color: T.text, borderBottom: `1px solid ${T.border}` }}
                      onMouseEnter={e => e.currentTarget.style.background = "#22C55E22"}
                      onMouseLeave={e => e.currentTarget.style.background = "transparent"}>
                      #{t}
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
              {applyTags.map(t => <TagPill key={t} tag={t} active T={T} onRemove={() => setApplyTags(p => p.filter(x => x !== t))} />)}
            </div>
          </div>

          {/* Tags to remove */}
          <div style={{ marginBottom: 10, padding: "10px 12px", background: T.bgInput, border: `1.5px solid ${T.border}`, borderRadius: 10 }}>
            <p style={{ fontFamily: "'Oswald',sans-serif", fontSize: 8, color: "#C8102E", letterSpacing: "0.2em", marginBottom: 6 }}>− TAGS TO REMOVE (tap to mark)</p>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
              {allTags.map(t => (
                <span key={t} onClick={() => setRemoveTags(p => p.includes(t) ? p.filter(x => x !== t) : [...p, t])}
                  style={{ padding: "3px 10px", borderRadius: "999px", fontSize: 10, fontFamily: "'Oswald',sans-serif", letterSpacing: "0.06em", cursor: "pointer", userSelect: "none", transition: "all 0.15s",
                    background: removeTags.includes(t) ? "#C8102E" : T.bgCard,
                    color: removeTags.includes(t) ? "#fff" : "#C8102E",
                    border: `1.5px solid ${removeTags.includes(t) ? "#C8102E" : "#C8102E44"}`,
                    textDecoration: removeTags.includes(t) ? "line-through" : "none",
                  }}>#{t}</span>
              ))}
            </div>
          </div>

          {/* Countries to add */}
          <div style={{ marginBottom: 10, padding: "10px 12px", background: T.bgInput, border: `1.5px solid ${T.border}`, borderRadius: 10 }}>
            <p style={{ fontFamily: "'Oswald',sans-serif", fontSize: 8, color: "#3B82F6", letterSpacing: "0.2em", marginBottom: 6 }}>🌍 COUNTRIES TO ADD</p>
            <CountryInput value={applyCountries} onChange={setApplyCountries} T={T} placeholder="Czech Republic, Germany…" />
          </div>

          {/* Filter by tag to narrow can list */}
          <div style={{ marginBottom: 8 }}>
            <p style={{ fontFamily: "'Oswald',sans-serif", fontSize: 8, color: T.textMuted, letterSpacing: "0.2em", marginBottom: 5 }}>🔍 FILTER LIST BY TAG</p>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
              {allTags.map(t => (
                <span key={t} onClick={() => toggleFilterTag(t)}
                  style={{ padding: "3px 10px", borderRadius: "999px", fontSize: 10, fontFamily: "'Oswald',sans-serif", letterSpacing: "0.06em", cursor: "pointer", userSelect: "none", transition: "all 0.15s",
                    background: filterTags.includes(t) ? "#3B82F6" : T.bgCard,
                    color: filterTags.includes(t) ? "#fff" : T.textMuted,
                    border: `1.5px solid ${filterTags.includes(t) ? "#3B82F6" : T.border}`,
                  }}>#{t}</span>
              ))}
            </div>
            {filterTags.length > 0 && (
              <button onClick={() => setFilterTags([])} style={{ marginTop: 5, background: "none", border: "none", color: T.textFaint, fontFamily: "'Oswald',sans-serif", fontSize: 8, cursor: "pointer", textDecoration: "underline", letterSpacing: "0.1em" }}>CLEAR FILTER</button>
            )}
          </div>

          {/* Can selector */}
          <div style={{ marginBottom: 12 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
              <p style={{ fontFamily: "'Oswald',sans-serif", fontSize: 8, color: T.textMuted, letterSpacing: "0.2em" }}>
                SELECT CANS ({selected.size} selected{filterTags.length > 0 ? `, showing ${visibleCans.length}` : ""})
              </p>
              <button onClick={toggleAll} style={{ background: "none", border: "none", color: "#C8102E", fontFamily: "'Oswald',sans-serif", fontSize: 9, cursor: "pointer", textDecoration: "underline", letterSpacing: "0.1em" }}>
                {allVisibleSelected ? "DESELECT VISIBLE" : "SELECT VISIBLE"}
              </button>
            </div>
            <div style={{ maxHeight: "28vh", overflowY: "auto", display: "flex", flexDirection: "column", gap: 5 }}>
              {visibleCans.map(c => (
                <div key={c.id} onClick={() => toggleCan(c.id)}
                  style={{ display: "flex", alignItems: "center", gap: 10, padding: "7px 10px", background: selected.has(c.id) ? "#C8102E0f" : T.bgInput, border: `1.5px solid ${selected.has(c.id) ? "#C8102E66" : T.border}`, borderRadius: 8, cursor: "pointer", transition: "all 0.12s" }}>
                  <div style={{ width: 18, height: 18, borderRadius: 4, border: `2px solid ${selected.has(c.id) ? "#C8102E" : T.border}`, background: selected.has(c.id) ? "#C8102E" : "transparent", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0, fontSize: 11, color: "#fff" }}>
                    {selected.has(c.id) ? "✓" : ""}
                  </div>
                  <div style={{ width: 28, height: 40, flexShrink: 0 }}>
                    {c.image ? <img src={c.image} alt="" style={{ width: "100%", height: "100%", objectFit: "contain", borderRadius: 3 }} /> : <CanSvg color={getCanColor(c.tags)} name={c.name} />}
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontFamily: "'Playfair Display',serif", fontSize: 12, color: T.text, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{c.name}</div>
                    <div style={{ display: "flex", gap: 3, flexWrap: "wrap", marginTop: 2 }}>{c.tags.slice(0, 4).map(t => <TagPill key={t} tag={t} T={T} />)}</div>
                    {(c.countries || []).length > 0 && (
                      <div style={{ fontSize: 10, color: T.textFaint, fontFamily: "Georgia,serif", marginTop: 2 }}>{(c.countries || []).join(", ")}</div>
                    )}
                  </div>
                </div>
              ))}
              {visibleCans.length === 0 && (
                <p style={{ fontFamily: "Georgia,serif", fontSize: 12, color: T.textFaint, fontStyle: "italic", textAlign: "center", padding: "16px 0" }}>No cans match selected filters</p>
              )}
            </div>
          </div>

          <button onClick={handleSave} disabled={selected.size === 0 || !hasChanges || saving}
            style={{ width: "100%", padding: "13px", background: (selected.size > 0 && hasChanges) ? "#C8102E" : T.border, border: "none", borderRadius: 11, color: "#fff", fontFamily: "'Oswald',sans-serif", fontSize: 13, fontWeight: 700, letterSpacing: "0.12em", cursor: "pointer", boxShadow: "0 4px 16px #C8102E33" }}>
            {saving ? "SAVING…" : `APPLY TO ${selected.size} CAN${selected.size !== 1 ? "S" : ""}`}
          </button>
        </>
      )}
    </ModalShell>
  );
}

// ─── RECOMPUTE COLORS MODAL ───────────────────────────────────────────────────
// Admin-only: pick the colour method used for new uploads and recompute, and
// compare every method side by side on a spread of real cans to choose the best.
function ColorMethodLab({ T, cans }) {
  const [active, setActive] = useState(getActiveColorMethodId());
  const [rows, setRows] = useState(null); // [{ name, image, colors: {methodId: hex|null} }]
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const choose = (id) => { setActiveColorMethodId(id); setActive(id); };

  const compare = async () => {
    const withImg = cans.filter(c => c.image);
    if (withImg.length === 0) { setErr("No cans with photos to compare."); return; }
    // spread the sample evenly across the collection
    const n = Math.min(8, withImg.length);
    const picks = Array.from({ length: n }, (_, i) => withImg[Math.floor(i * withImg.length / n)]);
    setBusy(true); setErr(""); setRows(null);
    const out = [];
    for (const can of picks) {
      try {
        const img = await loadImageCrossOrigin(can.image);
        const colors = {};
        for (const m of COLOR_METHODS) colors[m.id] = await computeAvgColor(img, m.id);
        out.push({ name: can.name, image: can.image, colors });
      } catch {
        out.push({ name: can.name, image: can.image, colors: null });
      }
      setRows([...out]);
    }
    setBusy(false);
  };

  const cardStyle = (on) => ({
    textAlign: "left", padding: "10px 12px", borderRadius: 10, cursor: "pointer",
    background: on ? "#C8102E" : T.bgCard, color: on ? "#fff" : T.textMuted,
    border: `2px solid ${on ? "#C8102E" : T.border}`, fontFamily: "'Oswald',sans-serif",
  });

  return (
    <div style={{ marginBottom: 18, paddingBottom: 14, borderBottom: `1.5px solid ${T.border}` }}>
      <div style={{ fontFamily: "'Oswald',sans-serif", fontSize: 11, color: T.textFaint, letterSpacing: "0.12em", marginBottom: 8 }}>
        🔬 COLOUR METHOD (ADMIN ONLY) — used for new uploads and for recompute
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(190px, 1fr))", gap: 8, marginBottom: 10 }}>
        {COLOR_METHODS.map(m => (
          <button key={m.id} onClick={() => choose(m.id)} style={cardStyle(active === m.id)}>
            <div style={{ fontSize: 12, fontWeight: 700, letterSpacing: "0.05em" }}>
              {active === m.id ? "● " : ""}{m.label}
            </div>
            <div style={{ fontSize: 10, opacity: 0.85, marginTop: 4, lineHeight: 1.4, fontFamily: "system-ui,sans-serif" }}>{m.description}</div>
          </button>
        ))}
      </div>

      <button onClick={compare} disabled={busy} style={{ width: "100%", padding: "10px", background: "transparent", border: `2px solid ${T.border}`, borderRadius: 10, color: T.textMuted, fontFamily: "'Oswald',sans-serif", fontSize: 12, fontWeight: 700, letterSpacing: "0.08em", cursor: busy ? "wait" : "pointer", marginBottom: 8 }}>
        {busy ? `⏳ Comparing… (${rows ? rows.length : 0} / 8)` : "🔬 COMPARE ALL METHODS ON 8 CANS"}
      </button>
      {err && <div style={{ fontSize: 11, color: "#C8102E", fontFamily: "'Oswald',sans-serif", marginBottom: 8 }}>{err}</div>}

      {rows && rows.length > 0 && (
        <div style={{ overflowX: "auto", marginTop: 8 }}>
          <table style={{ borderCollapse: "collapse", fontFamily: "'Oswald',sans-serif", fontSize: 10, color: T.textMuted }}>
            <thead>
              <tr>
                <th style={{ textAlign: "left", padding: "4px 8px", minWidth: 120 }}>Can</th>
                {COLOR_METHODS.map(m => (
                  <th key={m.id} onClick={() => choose(m.id)} title={m.description} style={{ padding: "4px 6px", cursor: "pointer", color: active === m.id ? "#C8102E" : T.textMuted, whiteSpace: "nowrap" }}>
                    {active === m.id ? "● " : ""}{m.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, i) => (
                <tr key={i} style={{ borderTop: `1px solid ${T.border}` }}>
                  <td style={{ padding: "6px 8px" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <img src={row.image} alt="" style={{ width: 26, height: 36, objectFit: "contain" }} />
                      <span style={{ maxWidth: 110, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{row.name}</span>
                    </div>
                  </td>
                  {COLOR_METHODS.map(m => {
                    const hex = row.colors ? row.colors[m.id] : null;
                    return (
                      <td key={m.id} style={{ padding: "6px", textAlign: "center" }} onClick={() => hex && choose(m.id)}>
                        {hex ? (
                          <>
                            <div title={`${m.label}: ${hex}`} style={{ width: 40, height: 28, margin: "0 auto", borderRadius: 6, background: hex, border: active === m.id ? "3px solid #C8102E" : `1px solid ${T.border}` }} />
                            <div style={{ marginTop: 3, fontSize: 9 }}>{hex}</div>
                          </>
                        ) : <span style={{ fontSize: 9 }}>—</span>}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          <div style={{ fontSize: 10, color: T.textFaint, marginTop: 6, fontFamily: "system-ui,sans-serif" }}>
            Click a method name or swatch to make it the active method. Judge by the swatch that best matches the can photo.
          </div>
        </div>
      )}
    </div>
  );
}

// One-off backfill utility: cans/wishes added before the avgColor feature
// shipped have no stored color. This loads each missing-color image cross-
// origin from Blob storage, samples it client-side, and saves the result.
function RecomputeColorsModal({ T, cans, onSaveCan, onClose }) {
  const [state, setState] = useState("idle"); // idle | loading | running | done
  const [progress, setProgress] = useState({ done: 0, total: 0, fail: 0 });
  const [log, setLog] = useState([]);
  const [wishes, setWishes] = useState([]);
  const [forceAll, setForceAll] = useState(false); // recompute even items that already have a color (e.g. after algorithm changes)

  useEffect(() => {
    if (!db.isConfigured()) return;
    db.getWishlist().then(rows => setWishes(rows ? rows.map(db.rowToWish) : [])).catch(() => {});
  }, []);

  const missing = [
    ...cans.filter(c => c.image && (!c.avgColor || !c.colorMethods)).map(c => ({ item: c, kind: "can" })),
    ...wishes.filter(w => w.image && !w.avgColor).map(w => ({ item: w, kind: "wish" })),
  ];
  const all = [
    ...cans.filter(c => c.image).map(c => ({ item: c, kind: "can" })),
    ...wishes.filter(w => w.image).map(w => ({ item: w, kind: "wish" })),
  ];
  const targets = forceAll ? all : missing;

  const addLog = (line) => setLog(l => [...l.slice(-60), line]);

  const run = async () => {
    setState("running");
    setProgress({ done: 0, total: targets.length, fail: 0 });
    let done = 0, fail = 0;
    for (const { item, kind } of targets) {
      try {
        const img = await loadImageCrossOrigin(item.image);
        const colorMethods = await computeAllColorMethods(img);
        const avgColor = colorMethods ? colorMethods[getActiveColorMethodId()] || null : null;
        if (!avgColor) throw new Error("no usable pixels");
        if (kind === "can") await onSaveCan({ ...item, avgColor, colorMethods });
        else await db.upsertWish({ ...item, avgColor }).catch(err => { throw err; });
        done++;
        addLog(`✅ ${item.name}`);
      } catch (err) {
        fail++;
        addLog(`⚠️ ${item.name} — ${err.message || "failed"}`);
      }
      setProgress({ done, total: targets.length, fail });
    }
    setState("done");
  };

  return (
    <ModalShell onClose={onClose} T={T}>
      <div style={{ fontFamily: "'Satisfy',cursive", fontSize: 28, color: "#C8102E", textAlign: "center", marginBottom: 4 }}>
        🎨 Recompute Colors
      </div>
      <div style={{ width: 46, height: 3, background: "#C8102E", margin: "0 auto 18px", borderRadius: 2 }} />

      {state === "idle" && <ColorMethodLab T={T} cans={cans} />}

      {state === "idle" && (
        <label style={{ display: "flex", alignItems: "center", gap: 8, justifyContent: "center", marginBottom: 14, fontFamily: "'Oswald',sans-serif", fontSize: 12, color: T.textMuted, letterSpacing: "0.03em", cursor: "pointer" }}>
          <input type="checkbox" checked={forceAll} onChange={e => setForceAll(e.target.checked)} style={{ width: 15, height: 15, cursor: "pointer" }} />
          Recompute all ({all.length}), including cans that already have a color
        </label>
      )}

      {targets.length === 0 ? (
        <p style={{ textAlign: "center", fontFamily: "'Oswald',sans-serif", fontSize: 12, color: T.textMuted, letterSpacing: "0.05em" }}>
          ✅ Every can and wishlist item already has a stored color.
        </p>
      ) : (
        <>
          <p style={{ textAlign: "center", fontFamily: "'Oswald',sans-serif", fontSize: 12, color: T.textMuted, letterSpacing: "0.05em", marginBottom: 16 }}>
            {forceAll
              ? `${targets.length} item${targets.length === 1 ? "" : "s"} will be recomputed — this samples each photo (ignoring the white border) and overwrites the stored color.`
              : `${targets.length} item${targets.length === 1 ? "" : "s"} missing a colour or per-method colours — this samples each photo (ignoring the white border) and saves the result so "Sort by color" works for them too.`}
          </p>
          {state === "idle" && (
            <button onClick={run} style={{ width: "100%", padding: "12px", background: "#C8102E", border: "none", borderRadius: 10, color: "#fff", fontFamily: "'Oswald',sans-serif", fontSize: 13, fontWeight: 700, letterSpacing: "0.1em", cursor: "pointer", marginBottom: 14 }}>
              ▶ START
            </button>
          )}
          {(state === "running" || state === "done") && (
            <>
              <div style={{ height: 8, borderRadius: 999, background: T.bgInput, overflow: "hidden", marginBottom: 8 }}>
                <div style={{ height: "100%", background: "#C8102E", width: `${targets.length ? (progress.done / targets.length) * 100 : 0}%`, transition: "width 0.2s" }} />
              </div>
              <p style={{ textAlign: "center", fontFamily: "'Oswald',sans-serif", fontSize: 11, color: T.textMuted, marginBottom: 14 }}>
                {progress.done} / {progress.total} {progress.fail > 0 && `(${progress.fail} failed)`} {state === "done" ? "— done!" : "…"}
              </p>
            </>
          )}
          {log.length > 0 && (
            <div style={{ maxHeight: 180, overflowY: "auto", background: T.bgInput, border: `1.5px solid ${T.border}`, borderRadius: 10, padding: "8px 12px", fontFamily: "monospace", fontSize: 10, color: T.textMuted, lineHeight: 1.6 }}>
              {log.map((l, i) => <div key={i}>{l}</div>)}
            </div>
          )}
        </>
      )}
    </ModalShell>
  );
}

// ─── DUPLICATE DETECTION ──────────────────────────────────────────────────────
// Groups cans that are likely the same physical can added more than once.
// Two signals, either of which counts as a match between a pair of cans:
//   1. Normalized names are identical (case/whitespace/punctuation-insensitive,
//      and common "(copy)"/"copy 2" suffixes from the COPY button are stripped).
//   2. Normalized names are highly similar (bigram/Dice coefficient) AND the
//      cans share at least one tag or country — similarity alone is too loose
//      (e.g. "Cola Zero" vs "Cola Light"), but similarity + shared metadata is
//      a strong signal without needing real image hashing.
// Matches are grouped with union-find so a chain of pairwise matches (A~B, B~C)
// surfaces as one group of three rather than two separate pairs.
function normalizeCanName(name) {
  return (name || "")
    .toLowerCase()
    .replace(/\(copy(?:\s*\d*)?\)/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+\d+$/, "") // trailing " 2", " 3" from repeated copies
    .trim();
}

function bigrams(s) {
  const out = new Set();
  for (let i = 0; i < s.length - 1; i++) out.add(s.slice(i, i + 2));
  return out;
}

function diceCoefficient(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const A = bigrams(a), B = bigrams(b);
  if (A.size === 0 || B.size === 0) return 0;
  let overlap = 0;
  for (const g of A) if (B.has(g)) overlap++;
  return (2 * overlap) / (A.size + B.size);
}

// Live check used by Add/Edit and Bulk Upload: which existing cans look like
// the one being entered? Same rules as the duplicate scanner, plus a stricter
// "very similar name" rule that fires without shared tags (the user usually
// types the name before adding tags).
function findSimilarCans(candidate, existing, { limit = 3 } = {}) {
  const n = normalizeCanName(candidate.name);
  if (!n || n.length < 3) return [];
  const out = [];
  for (const c of existing || []) {
    if (!c || c.id === candidate.id) continue;
    const m = normalizeCanName(c.name);
    if (!m) continue;
    let reason = "";
    if (m === n) reason = "same name";
    else {
      const sim = diceCoefficient(n, m);
      const sharedTag = (candidate.tags || []).some(t => (c.tags || []).includes(t));
      const sharedCountry = (candidate.countries || []).some(x => (c.countries || []).includes(x));
      if (sim >= 0.85 || (sim >= 0.72 && (sharedTag || sharedCountry))) reason = `similar name (${Math.round(sim * 100)}%)`;
    }
    if (reason) out.push({ can: c, reason, exact: reason === "same name" });
  }
  return out.sort((a, b) => (b.exact - a.exact)).slice(0, limit);
}

function DuplicateWarning({ matches, T, compact = false, where = "COLLECTION" }) {
  if (!matches || matches.length === 0) return null;
  return (
    <div style={{ background: "#FF6B0014", border: "1.5px solid #FF6B00", borderRadius: 9, padding: compact ? "6px 8px" : "9px 11px", marginBottom: compact ? 6 : 12 }}>
      <p style={{ fontFamily: "'Oswald',sans-serif", fontSize: compact ? 9 : 10, color: "#FF6B00", letterSpacing: "0.1em", marginBottom: 6, fontWeight: 700 }}>
        ⚠️ {matches.some(m => m.exact) ? `THIS CAN IS ALREADY IN THE ${where}` : `A VERY SIMILAR CAN IS ALREADY IN THE ${where}`}
      </p>
      <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
        {matches.map(({ can, reason }) => (
          <div key={can.id} style={{ display: "flex", alignItems: "center", gap: 8 }}>
            {can.image
              ? <img src={can.image} alt="" style={{ width: 26, height: 36, objectFit: "contain", borderRadius: 3, flexShrink: 0 }} />
              : <div style={{ width: 26, height: 36, flexShrink: 0 }} />}
            <div style={{ minWidth: 0 }}>
              <div style={{ fontFamily: "Georgia,serif", fontSize: 12, color: T.text, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{can.name}</div>
              <div style={{ fontFamily: "'Oswald',sans-serif", fontSize: 9, color: T.textMuted, letterSpacing: "0.08em" }}>{reason.toUpperCase()}</div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function findDuplicateGroups(cans, { similarityThreshold = 0.72 } = {}) {
  const n = cans.length;
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  const union = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent[ra] = rb; };

  const normalized = cans.map(c => normalizeCanName(c.name));
  const reasons = new Map(); // "i-j" -> reason string, for display

  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (!normalized[i] || !normalized[j]) continue;
      const exact = normalized[i] === normalized[j];
      let matched = false, reason = "";
      if (exact) {
        matched = true; reason = "same name";
      } else {
        const sim = diceCoefficient(normalized[i], normalized[j]);
        if (sim >= similarityThreshold) {
          const sharedTag = (cans[i].tags || []).some(t => (cans[j].tags || []).includes(t));
          const sharedCountry = (cans[i].countries || []).some(c => (cans[j].countries || []).includes(c));
          if (sharedTag || sharedCountry) {
            matched = true; reason = `similar name (${Math.round(sim * 100)}%)`;
          }
        }
      }
      if (matched) { union(i, j); reasons.set(`${i}-${j}`, reason); }
    }
  }

  const groups = new Map(); // root -> [indices]
  for (let i = 0; i < n; i++) {
    const r = find(i);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r).push(i);
  }

  return [...groups.values()]
    .filter(idxs => idxs.length > 1)
    .map(idxs => {
      // Pick the best available reason within the group for display
      let reason = "similar name";
      for (let a = 0; a < idxs.length; a++) {
        for (let b = a + 1; b < idxs.length; b++) {
          const r = reasons.get(`${idxs[a]}-${idxs[b]}`) || reasons.get(`${idxs[b]}-${idxs[a]}`);
          if (r === "same name") { reason = r; break; }
          if (r) reason = r;
        }
      }
      return { cans: idxs.map(i => cans[i]).sort((a, b) => a.addedAt - b.addedAt), reason };
    })
    .sort((a, b) => b.cans.length - a.cans.length);
}

// ─── DUPLICATE SCAN MODAL ─────────────────────────────────────────────────────

function DuplicateScanModal({ T, cans, onDeleteCan, onClose }) {
  const [dismissed, setDismissed] = useState(() => new Set(loadDismissedDupes())); // persisted "not a duplicate" groups
  const [deleting, setDeleting] = useState(null);

  const groups = useMemo(() => findDuplicateGroups(cans), [cans]);
  const groupKey = g => g.cans.map(c => c.id).join("|");
  const visibleGroups = groups.filter(g => !dismissed.has(groupKey(g)));

  const dismissGroup = (key) => {
    setDismissed(s => {
      const next = new Set(s);
      next.add(key);
      saveDismissedDupes([...next]);
      return next;
    });
  };

  const handleDelete = async (id) => {
    setDeleting(id);
    await onDeleteCan(id);
    setDeleting(null);
  };

  return (
    <ModalShell onClose={onClose} T={T}>
      <div style={{ fontFamily: "'Satisfy',cursive", fontSize: 28, color: "#C8102E", textAlign: "center", marginBottom: 4 }}>
        🔎 Duplicate Scan
      </div>
      <div style={{ width: 46, height: 3, background: "#C8102E", margin: "0 auto 18px", borderRadius: 2 }} />

      {visibleGroups.length === 0 ? (
        <p style={{ textAlign: "center", fontFamily: "'Oswald',sans-serif", fontSize: 12, color: T.textMuted, letterSpacing: "0.05em" }}>
          ✅ No likely duplicates found in your collection.
        </p>
      ) : (
        <>
          <p style={{ textAlign: "center", fontFamily: "'Oswald',sans-serif", fontSize: 11, color: T.textMuted, letterSpacing: "0.05em", marginBottom: 16 }}>
            Found {visibleGroups.length} possible duplicate group{visibleGroups.length === 1 ? "" : "s"}. Review and remove the ones you don't need.
          </p>
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            {visibleGroups.map(g => {
              const key = groupKey(g);
              return (
                <div key={key} style={{ background: "#C8102E0a", border: `1.5px solid #C8102E33`, borderRadius: 12, padding: 12 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                    <span style={{ fontFamily: "'Oswald',sans-serif", fontSize: 9, color: "#C8102E", letterSpacing: "0.1em" }}>
                      ⚠️ {g.reason.toUpperCase()}
                    </span>
                    <button onClick={() => dismissGroup(key)}
                      style={{ background: "none", border: "none", color: T.textFaint, fontFamily: "'Oswald',sans-serif", fontSize: 9, cursor: "pointer", textDecoration: "underline", letterSpacing: "0.05em" }}>
                      NOT A DUPLICATE
                    </button>
                  </div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
                    {g.cans.map(c => (
                      <div key={c.id} style={{ width: 108, background: T.bgCard, border: `1.5px solid ${T.border}`, borderRadius: 9, padding: 7, textAlign: "center" }}>
                        <img src={c.image} alt={c.name} style={{ width: "100%", height: 90, objectFit: "cover", borderRadius: 6, marginBottom: 5, display: "block", background: T.bgInput }} />
                        <p style={{ fontFamily: "Georgia,serif", fontSize: 10.5, color: T.text, marginBottom: 3, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{c.name}</p>
                        <p style={{ fontFamily: "'Oswald',sans-serif", fontSize: 8, color: T.textFaint, letterSpacing: "0.05em", marginBottom: 6 }}>{c.dateUnknown ? "DATE UNKNOWN" : fmtDate(c.addedAt)}</p>
                        <button
                          onClick={() => { if (window.confirm(`Delete "${c.name}"? This can't be undone.`)) handleDelete(c.id); }}
                          disabled={deleting === c.id}
                          style={{ width: "100%", padding: "5px 0", background: "transparent", border: "1.5px solid #C8102E66", borderRadius: 6, color: "#C8102E", fontFamily: "'Oswald',sans-serif", fontSize: 9, letterSpacing: "0.05em", cursor: deleting === c.id ? "wait" : "pointer" }}>
                          {deleting === c.id ? "…" : "🗑 DELETE"}
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}
    </ModalShell>
  );
}

// ─── TAG COLOR MODAL ──────────────────────────────────────────────────────────

function TagColorModal({ T, allTags, customColors, tagRoles: initialTagRoles, onSave, onClose }) {
  const [colors, setColors] = useState({ ...customColors });
  const [newTag, setNewTag] = useState("");
  const [newColor, setNewColor] = useState("#C8102E");
  const [newHex, setNewHex] = useState("#C8102E");
  const [editHex, setEditHex] = useState({});
  const [tagRoles, setTagRoles] = useState(() => initialTagRoles || loadTagRoles());
  const [tab, setTab] = useState("colors"); // "colors" | "roles"
  const PRESETS = ["#C8102E","#FF6B00","#FFCC00","#22C55E","#00843D","#3B82F6","#004B93","#8B5CF6","#EC4899","#14B8A6","#F97316","#888888"];
  const isValidHex = h => /^#[0-9A-Fa-f]{6}$/.test(h);

  const coloredTags = Object.keys(colors).sort();
  const builtinTags = Object.keys(BRAND_COLORS).filter(k => k !== "default" && !colors[k]).sort();

  // Brand tags = tags that have an explicit color (custom or built-in)
  const brandTagsWithColor = [...new Set([...Object.keys(colors), ...Object.keys(BRAND_COLORS).filter(k => k !== "default")])].sort();
  // Tags that are neither colored (brand) nor marked size — candidates to organize
  const uncategorizedTags = allTags.filter(t => !colors[t] && !BRAND_COLORS[t] && tagRoles[t] !== "size").sort();

  const toggleSizeRole = (tag) => {
    setTagRoles(r => {
      const next = { ...r };
      if (next[tag] === "size") delete next[tag];
      else next[tag] = "size";
      return next;
    });
  };

  const addTag = () => {
    const t = newTag.trim().toLowerCase().replace(/\s+/g, "-");
    if (!t) return;
    setColors(c => ({ ...c, [t]: newColor }));
    setNewTag(""); setNewColor("#C8102E"); setNewHex("#C8102E");
  };
  const updateColor = (tag, hex) => { if (!isValidHex(hex)) return; setColors(c => ({ ...c, [tag]: hex })); };
  const removeColor = (tag) => { const c = { ...colors }; delete c[tag]; setColors(c); };
  const makeBrand = (tag) => {
    setColors(c => {
      if (c[tag] || BRAND_COLORS[tag]) return c; // already a brand
      const used = new Set([...Object.values(c), ...Object.values(BRAND_COLORS)]);
      const unused = PRESETS.filter(p => !used.has(p));
      const pool = unused.length ? unused : PRESETS;
      const pick = pool[Math.floor(Math.random() * pool.length)];
      return { ...c, [tag]: pick };
    });
  };

  const HexField = ({ value, onChange }) => {
    const [raw, setRaw] = useState(value);
    useEffect(() => setRaw(value), [value]);
    const v = isValidHex(raw.startsWith("#") ? raw : "#" + raw);
    return (
      <input value={raw}
        onChange={e => { setRaw(e.target.value); const h = e.target.value.startsWith("#") ? e.target.value : "#" + e.target.value; if (isValidHex(h)) onChange(h); }}
        onBlur={() => { const h = raw.startsWith("#") ? raw : "#" + raw; if (!isValidHex(h)) setRaw(value); }}
        placeholder="C8102E" maxLength={7}
        style={{ width: 72, padding: "7px 8px", background: T.bgCard, border: `1.5px solid ${v ? "#22C55E" : T.border}`, borderRadius: 8, color: T.text, fontFamily: "monospace", fontSize: 12, textAlign: "center" }} />
    );
  };

  const Swatches = ({ cur, onPick }) => (
    <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
      {PRESETS.map(c => (
        <div key={c} onClick={() => onPick(c)} style={{ width: 20, height: 20, borderRadius: "50%", background: c, cursor: "pointer", boxShadow: cur === c ? `0 0 0 2px #fff, 0 0 0 4px ${c}` : "0 1px 2px #00000022", flexShrink: 0, transition: "box-shadow 0.12s" }} />
      ))}
      <label title="Custom color picker" style={{ width: 20, height: 20, borderRadius: "50%", background: "conic-gradient(red,yellow,lime,cyan,blue,magenta,red)", cursor: "pointer", flexShrink: 0, overflow: "hidden", position: "relative", boxShadow: "0 1px 2px #00000022" }}>
        <input type="color" value={cur || "#C8102E"} onChange={e => onPick(e.target.value)} style={{ opacity: 0, width: "100%", height: "100%", position: "absolute", cursor: "pointer" }} />
      </label>
    </div>
  );

  const SectionLabel = ({ children, hint }) => (
    <div style={{ display: "flex", alignItems: "baseline", gap: 8, marginBottom: 10 }}>
      <p style={{ fontFamily: "'Oswald',sans-serif", fontSize: 10, fontWeight: 600, color: T.text, letterSpacing: "0.14em", margin: 0 }}>{children}</p>
      {hint && <span style={{ fontFamily: "Georgia,serif", fontSize: 11, fontStyle: "italic", color: T.textFaint }}>{hint}</span>}
    </div>
  );

  const TabBtn = ({ id, label, count }) => (
    <button onClick={() => setTab(id)} style={{
      flex: 1, padding: "9px 0", background: "none", border: "none", borderBottom: `2.5px solid ${tab === id ? "#C8102E" : "transparent"}`,
      color: tab === id ? "#C8102E" : T.textMuted, fontFamily: "'Oswald',sans-serif", fontSize: 11, fontWeight: tab === id ? 700 : 500,
      letterSpacing: "0.1em", cursor: "pointer", transition: "color 0.15s,border-color 0.15s",
    }}>{label}{typeof count === "number" && count > 0 ? ` · ${count}` : ""}</button>
  );

  return (
    <ModalShell onClose={onClose} T={T}>
      <div style={{ fontFamily: "'Satisfy',cursive", fontSize: 28, color: "#C8102E", textAlign: "center", marginBottom: 2 }}>Tag Studio</div>
      <p style={{ fontFamily: "Georgia,serif", fontSize: 11, color: T.textFaint, textAlign: "center", fontStyle: "italic", marginBottom: 16 }}>colors make a tag a brand · roles organize the rest</p>

      {/* Tabs */}
      <div style={{ display: "flex", borderBottom: `1.5px solid ${T.border}`, marginBottom: 16 }}>
        <TabBtn id="colors" label="COLORS" count={brandTagsWithColor.length} />
        <TabBtn id="roles" label="SIZE ROLES" count={allTags.filter(t => tagRoles[t] === "size").length} />
      </div>

      {tab === "colors" && (
        <>
          {/* Add new */}
          <div style={{ background: "linear-gradient(135deg,#fff,#fdfaf6)", border: `1.5px solid ${T.border}`, borderRadius: 12, padding: "14px 16px", marginBottom: 16, boxShadow: "0 1px 3px #00000008" }}>
            <SectionLabel>NEW BRAND COLOR</SectionLabel>
            <div style={{ display: "flex", gap: 8, marginBottom: 11, alignItems: "center" }}>
              <div style={{ width: 34, height: 34, borderRadius: "50%", background: newColor, flexShrink: 0, boxShadow: `0 0 0 3px #fff, 0 0 0 4px ${T.border}` }} />
              <input value={newTag} onChange={e => setNewTag(e.target.value)} onKeyDown={e => e.key === "Enter" && addTag()} placeholder="tag name, e.g. monster"
                style={{ flex: 1, padding: "8px 11px", background: T.bgCard, border: `1.5px solid ${T.border}`, borderRadius: 8, color: T.text, fontFamily: "Georgia,serif", fontSize: 13, minWidth: 0 }} />
              <span style={{ color: T.textFaint, fontFamily: "monospace", fontSize: 12 }}>#</span>
              <HexField value={newHex} onChange={h => { setNewColor(h); setNewHex(h); }} />
            </div>
            <Swatches cur={newColor} onPick={c => { setNewColor(c); setNewHex(c); }} />
            <button onClick={addTag} disabled={!newTag.trim()} style={{ width: "100%", marginTop: 12, padding: "10px", background: newTag.trim() ? "#C8102E" : T.border, border: "none", borderRadius: 9, color: newTag.trim() ? "#fff" : T.textFaint, fontFamily: "'Oswald',sans-serif", fontSize: 12, fontWeight: 700, letterSpacing: "0.12em", cursor: newTag.trim() ? "pointer" : "not-allowed", transition: "background 0.15s" }}>ADD COLOR</button>
          </div>

          {/* Custom colored tags */}
          {coloredTags.length > 0 && (
            <div style={{ marginBottom: 16 }}>
              <SectionLabel>YOUR BRANDS</SectionLabel>
              <div style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: "24vh", overflowY: "auto", paddingRight: 2 }}>
                {coloredTags.map(tag => (
                  <div key={tag} style={{ display: "flex", alignItems: "center", gap: 9, background: T.bgInput, borderRadius: 9, padding: "8px 10px 8px 6px" }}>
                    <div style={{ width: 22, height: 22, borderRadius: "50%", background: colors[tag], flexShrink: 0 }} />
                    <span style={{ fontFamily: "'Oswald',sans-serif", fontSize: 12, color: T.text, flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>#{tag}</span>
                    <Swatches cur={colors[tag]} onPick={c => { updateColor(tag, c); setEditHex(p => ({ ...p, [tag]: c })); }} />
                    <HexField value={editHex[tag] || colors[tag]} onChange={h => { updateColor(tag, h); setEditHex(p => ({ ...p, [tag]: h })); }} />
                    <button onClick={() => removeColor(tag)} style={{ width: 24, height: 24, background: "none", border: "none", borderRadius: 6, color: T.textFaint, cursor: "pointer", fontSize: 16, padding: 0, lineHeight: 1, flexShrink: 0 }}>×</button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Built-in brands */}
          {builtinTags.length > 0 && (
            <div style={{ marginBottom: 16 }}>
              <SectionLabel hint="tap to add with its default color">SUGGESTED</SectionLabel>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                {builtinTags.map(tag => (
                  <div key={tag} onClick={() => { setNewTag(tag); setNewColor(BRAND_COLORS[tag]); setNewHex(BRAND_COLORS[tag]); }}
                    style={{ display: "flex", alignItems: "center", gap: 5, padding: "5px 11px 5px 7px", background: T.bgCard, border: `1px solid ${T.border}`, borderRadius: "999px", cursor: "pointer" }}>
                    <div style={{ width: 9, height: 9, borderRadius: "50%", background: BRAND_COLORS[tag] }} />
                    <span style={{ fontFamily: "'Oswald',sans-serif", fontSize: 10, color: T.textMuted }}>#{tag}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Verification summary — click any tag to make it a brand */}
          {uncategorizedTags.length > 0 && (
            <div style={{ background: "#FF6B0011", border: "1px solid #FF6B0044", borderRadius: 9, padding: "9px 12px", marginBottom: 6 }}>
              <p style={{ fontFamily: "Georgia,serif", fontSize: 11, color: "#B85400", margin: "0 0 8px", lineHeight: 1.5 }}>
                <strong>{uncategorizedTags.length}</strong> tag{uncategorizedTags.length === 1 ? "" : "s"} still without a color or size role — tap to make it a brand
              </p>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                {uncategorizedTags.map(tag => (
                  <div key={tag} onClick={() => makeBrand(tag)}
                    title="Click to assign a brand color"
                    style={{ display: "flex", alignItems: "center", gap: 5, padding: "5px 11px", background: T.bgCard, border: "1px dashed #FF6B0066", borderRadius: "999px", cursor: "pointer", transition: "background 0.12s,border-color 0.12s" }}>
                    <span style={{ fontFamily: "'Oswald',sans-serif", fontSize: 10, color: "#B85400" }}>#{tag}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}

      {tab === "roles" && (
        <div style={{ marginBottom: 6 }}>
          <SectionLabel hint="tap to mark/unmark, e.g. 330ml, 500ml">SIZE TAGS</SectionLabel>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {allTags.map(tag => {
              const isSize = tagRoles[tag] === "size";
              return (
                <div key={tag} onClick={() => toggleSizeRole(tag)}
                  style={{ display: "flex", alignItems: "center", gap: 5, padding: "6px 12px", background: isSize ? "#3B82F6" : T.bgCard, border: `1px solid ${isSize ? "#3B82F6" : T.border}`, borderRadius: "999px", cursor: "pointer", transition: "background 0.12s,border-color 0.12s" }}>
                  <span style={{ fontFamily: "'Oswald',sans-serif", fontSize: 11, color: isSize ? "#fff" : T.textMuted }}>#{tag}</span>
                  {isSize && <span style={{ fontSize: 11 }}>📏</span>}
                </div>
              );
            })}
          </div>
        </div>
      )}

      <button onClick={() => { saveCustomColors(colors); saveTagRoles(tagRoles); db.saveTagMeta({ colors, roles: tagRoles }).catch(() => {}); onSave(colors, tagRoles); onClose(); }} style={{ width: "100%", marginTop: 18, padding: "13px", background: "#C8102E", border: "none", borderRadius: 11, color: "#fff", fontFamily: "'Oswald',sans-serif", fontSize: 14, fontWeight: 700, letterSpacing: "0.15em", cursor: "pointer", boxShadow: "0 4px 16px #C8102E33" }}>
        SAVE
      </button>
    </ModalShell>
  );
}


// ─── LOADING SPINNER ──────────────────────────────────────────────────────────

function LoadingSpinner({ T }) {
  return (
    <div style={{ textAlign: "center", padding: "60px 0" }}>
      <div style={{ fontSize: 40, animation: "spin 1s linear infinite", display: "inline-block", marginBottom: 12 }}>🥤</div>
      <p style={{ fontFamily: "'Oswald',sans-serif", color: T.textMuted, fontSize: 11, letterSpacing: "0.2em" }}>LOADING…</p>
    </div>
  );
}

// ─── COLLECTION PAGE ──────────────────────────────────────────────────────────

function CollectionPage({ T, L, isAdmin, canAdvanced = false }) {
  const colorPrefs = useColorSortPrefs(canAdvanced);
  const [colorPanelOpen, setColorPanelOpen] = useState(false);
  const [cans, setCans] = useState([]);
  const [loading, setLoading] = useState(true);
  const location = useLocation();
  const navigate = useNavigate();

  // Read initial state from URL params
  const searchParams = new URLSearchParams(location.search);
  const [search, setSearch] = useState(searchParams.get("q") || "");
  const [activeTags, setActiveTags] = useState(() => { const t = searchParams.get("tag"); return t ? t.split(",").filter(Boolean) : []; });
  const [sort, setSort] = useState(searchParams.get("sort") || "newest");
  const [viewMode, setViewMode] = useState(() => { const v = searchParams.get("view"); return v === "grid" ? "grid3" : (v || "grid3"); });
  const isMobile = useIsMobile();
  const [modal, setModal] = useState(null);
  const [pinned, setPinned] = useState([]);
  const [loadError, setLoadError] = useState(null); // surfaces real Supabase fetch failures instead of silently showing sample data
  const [customColors, setCustomColors] = useState(() => loadCustomColors());
  const [activeCountry, setActiveCountry] = useState(searchParams.get("country") || null);

  // Sync filters to URL (skip ?can= deep links)
  useEffect(() => {
    if (skipUrlSync.current) return;
    const p = new URLSearchParams();
    if (search) p.set("q", search);
    if (activeTags.length > 0) p.set("tag", activeTags.join(","));
    if (sort !== "newest") p.set("sort", sort);
    if (viewMode !== "grid3") p.set("view", viewMode);
    if (activeCountry) p.set("country", activeCountry);
    const qs = p.toString();
    navigate(qs ? `/?${qs}` : "/", { replace: true });
  }, [search, activeTags, sort, viewMode, activeCountry]);

  const skipUrlSync = useRef(false);

  useEffect(() => {
    if (!db.isConfigured()) { setCans(SAMPLE_CANS); setLoading(false); return; }
    db.getCans().then(rows => {
      const loaded = rows.map(db.rowToCan);
      setCans(loaded);
      setLoading(false);
      // Deep link: ?can=ID opens that can's detail modal
      const params = new URLSearchParams(window.location.search);
      const canId = params.get("can");
      if (canId) {
        const target = loaded.find(c => c.id === canId);
        if (target) setModal({ can: target });
        params.delete("can");
        const qs = params.toString();
        skipUrlSync.current = true;
        window.history.replaceState({}, "", qs ? `/?${qs}` : "/");
        setTimeout(() => { skipUrlSync.current = false; }, 50);
      }
      // Load pinned separately — non-fatal if table doesn't exist yet
      db.getPinned().then(pinnedRows => {
        setPinned(pinnedRows.filter(r => r.type === "can").map(r => r.can_id));
      }).catch(() => {});
      // Load tag colors/roles from Supabase — non-fatal if table doesn't exist yet.
      // This is what makes Brand/Size tag sections show up for EVERY visitor
      // (including signed-out users on a fresh device), not just the browser
      // that originally set them up in Tag Studio via localStorage.
      db.getTagMeta().then(meta => {
        setCustomColors(meta.colors);
        setTagRoles(meta.roles);
        saveCustomColors(meta.colors);
        saveTagRoles(meta.roles);
      }).catch(() => {});
    }).catch(err => {
      console.error("CanVault: failed to load cans from Supabase —", err);
      setLoadError(err.message || String(err));
      setCans(SAMPLE_CANS); setLoading(false);
    });
  }, []);

  const [tagSortMode, setTagSortMode] = useState("alpha"); // "alpha" | "count"
  const [tagSearch, setTagSearch] = useState("");
  const [tagRoles, setTagRoles] = useState(() => loadTagRoles());
  // Narrow tag options to only tags that co-occur with the cans matching the currently active tags.
  const { allTagsRaw, tagCounts, allTags, brandTags, sizeTags } = useTagFilterPipeline(cans, { activeTags, tagRoles, customColors, tagSearch, tagSortMode });

  const allCountries = useMemo(
    () => [...new Set(cans.flatMap(c => c.countries || []).filter(Boolean))].sort(),
    [cans]
  );

  // Pinned cans always first. Memoized on the actual filter/sort inputs instead of
  // re-filtering + re-sorting the whole collection on every render.
  const { allFiltered, shelfFiltered } = useMemo(() => {
    const baseFiltered = cans.filter(can => {
      const s = search.toLowerCase();
      const matchSearch = (!s || can.name.toLowerCase().includes(s) || can.tags.some(t => t.includes(s)));
      const matchTags = activeTags.length === 0 || activeTags.every(t => can.tags.includes(t));
      const matchCountry = !activeCountry || (can.countries || []).includes(activeCountry);
      return matchSearch && matchTags && matchCountry;
    });
    const filtered = sortCans(baseFiltered.filter(c => !pinned.includes(c.id)), sort, tagRoles, colorPrefs.opts);
    const pinnedCans = baseFiltered.filter(c => pinned.includes(c.id));
    const ordered = [...pinnedCans, ...filtered];
    return {
      allFiltered: ordered.filter(c => !c.tags.includes(SHELF_TAG)),
      shelfFiltered: ordered.filter(c => c.tags.includes(SHELF_TAG)),
    };
  }, [cans, search, activeTags, activeCountry, pinned, sort, tagRoles, colorPrefs.opts]);

  const mainTotal = useMemo(() => cans.filter(c => !c.tags.includes(SHELF_TAG)).length, [cans]);

  const colorUi = canAdvanced && sort === "color" ? {
    methodId: colorPrefs.methodId, setMethodId: colorPrefs.setMethodId,
    scope: colorPrefs.scope, setScope: colorPrefs.setScope,
    notComputed: cans.filter(c => !c.colorMethods).length, total: cans.length,
  } : null;

  const togglePin = async (id) => {
    const was = pinned.includes(id);
    setPinned(p => was ? p.filter(x => x !== id) : [...p, id]);
    if (db.isConfigured()) {
      try { was ? await db.unpinItem(id, "can") : await db.pinItem(id, "can"); }
      catch { setPinned(p => was ? [...p, id] : p.filter(x => x !== id)); }
    }
  };

  const saveCan = async (can, { closeModal = true, refetch = true } = {}) => {
    if (db.isConfigured()) {
      await db.upsertCan(can).catch(console.error);
      if (refetch) {
        const rows = await db.getCans().catch(() => null);
        if (rows) setCans(rows.map(db.rowToCan));
      } else {
        // Optimistic update — just prepend/update locally
        setCans(p => p.find(c => c.id === can.id) ? p.map(c => c.id === can.id ? can : c) : [can, ...p]);
      }
    } else {
      setCans(p => p.find(c => c.id === can.id) ? p.map(c => c.id === can.id ? can : c) : [can, ...p]);
    }
    if (closeModal) setModal(null);
  };

  const removeCan = async id => {
    const can = cans.find(c => c.id === id);
    if (db.isConfigured()) await db.deleteCan(id).catch(console.error);
    if (can?.image && can.image.startsWith("http")) await deleteFromBlob(can.image);
    setCans(p => p.filter(c => c.id !== id));
  };

  // Duplicate detection — recomputed whenever the collection changes.
  const [dismissedDupes, setDismissedDupes] = useState(() => new Set(loadDismissedDupes()));
  const duplicateGroups = useMemo(
    () => findDuplicateGroups(cans).filter(g => !dismissedDupes.has(g.cans.map(c => c.id).join("|"))),
    [cans, dismissedDupes]
  );
  // Re-sync the dismissed set when the scan modal closes, in case something was dismissed inside it.
  const closeDuplicatesModal = () => { setDismissedDupes(new Set(loadDismissedDupes())); setModal(null); };

  // ── Keyboard shortcuts ──────────────────────────────────────────────────
  // Ignored while typing in any input/textarea/select or while a modal is
  // open (except the DetailModal's own arrow-key navigation, handled there).
  const searchInputRef = useRef(null);
  useEffect(() => {
    const handler = (e) => {
      const tag = document.activeElement?.tagName;
      const isTyping = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || document.activeElement?.isContentEditable;
      if (isTyping) return; // never hijack keys while the person is typing somewhere
      if (modal) return; // let open modals (DetailModal, etc.) own the keyboard
      if (e.key === "/") { e.preventDefault(); searchInputRef.current?.focus(); return; }
      if (e.key === "r" || e.key === "R") { if (allFiltered.length > 0) setModal({ can: allFiltered[Math.floor(Math.random() * allFiltered.length)] }); return; }
      if (e.key === "1") { setViewMode("tile"); return; }
      if (e.key === "2") { setViewMode("grid2"); return; }
      if (e.key === "3") { setViewMode("grid3"); return; }
      if (e.key === "4") { setViewMode("grid4"); return; }
      if (e.key === "5") { setViewMode("collage"); return; }
      if (!isAdmin) return;
      if (e.key === "n" || e.key === "N") { setModal("add"); return; }
      if (e.key === "b" || e.key === "B") { setModal("bulk"); return; }
      if (e.key === "d" || e.key === "D") { setModal("duplicates"); return; }
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [modal, allFiltered, isAdmin]);

  const renderCans = list => (
    viewMode === "tile" ? (
        <div style={{ maxWidth: 1100, margin: "0 auto", display: "flex", flexDirection: "column", gap: 8 }}>
          {list.map((can, i) => <TileCard key={can.id} can={can} i={i} tut={list === allFiltered && i === 0} T={T} customColors={customColors} onClick={() => setModal({ can })} pinned={pinned.includes(can.id)} onPin={isAdmin ? () => togglePin(can.id) : null} />)}
        </div>
      ) : (
        <div style={viewMode === "collage" ? { display: "flex", flexWrap: "wrap", gap: 0 } : { display: "grid", gridTemplateColumns: gridColumnsFor(viewMode, isMobile), gap: viewMode === "grid4" ? 2 : viewMode === "grid3" ? 3 : 4 }}>
          {list.map((can, i) => viewMode === "collage"
            ? <CollageCard key={can.id} item={can} i={i} T={T} customColors={customColors} onClick={() => setModal({ can })} pinned={pinned.includes(can.id)} onPin={isAdmin ? () => togglePin(can.id) : null} rowH={isMobile ? 100 : 160} />
            : <GridCard key={can.id} can={can} i={i} tut={list === allFiltered && i === 0} T={T} customColors={customColors} hideLabel={viewMode === "grid4"} onClick={() => setModal({ can })} pinned={pinned.includes(can.id)} onPin={isAdmin ? () => togglePin(can.id) : null} />)}
          {viewMode === "collage" && <div style={{ flexGrow: 9999 }} />}
        </div>
      )
  );

  return (
    <div>
      {!db.isConfigured() && (
        <div style={{ background: "#FF6B0022", border: "2px solid #FF6B00", borderRadius: 10, padding: "10px 14px", marginBottom: 14, fontFamily: "'Oswald',sans-serif", fontSize: 10, color: "#FF6B00", letterSpacing: "0.1em" }}>
          ⚠️ SUPABASE NOT CONFIGURED — showing sample data. See setup guide.
        </div>
      )}
      {db.isConfigured() && loadError && (
        <div style={{ background: "#C8102E22", border: "2px solid #C8102E", borderRadius: 10, padding: "10px 14px", marginBottom: 14, fontFamily: "'Oswald',sans-serif", fontSize: 10, color: "#C8102E", letterSpacing: "0.05em" }}>
          ⚠️ COULDN'T LOAD YOUR CANS FROM SUPABASE — showing sample data instead. <span style={{ fontFamily: "monospace", letterSpacing: "normal", opacity: 0.8 }}>{loadError}</span>
        </div>
      )}
      {isAdmin && !loading && duplicateGroups.length > 0 && (
        <div onClick={() => setModal("duplicates")} style={{ cursor: "pointer", background: "#FF6B0022", border: "2px solid #FF6B00", borderRadius: 10, padding: "10px 14px", marginBottom: 14, fontFamily: "'Oswald',sans-serif", fontSize: 10, color: "#FF6B00", letterSpacing: "0.1em", display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
          <span>⚠️ {duplicateGroups.length} POSSIBLE DUPLICATE GROUP{duplicateGroups.length === 1 ? "" : "S"} FOUND</span>
          <span style={{ textDecoration: "underline" }}>REVIEW →</span>
        </div>
      )}
      {loading ? <LoadingSpinner T={T} /> : <>
      {/* Controls stay at a comfortable reading width even when the page itself goes full-bleed */}
      <div style={{ maxWidth: 1100, margin: "0 auto" }}>
      {/* Search */}
      <div data-tut="search" style={{ position: "relative", marginBottom: 14 }}>
        <div style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: 44, display: "flex", alignItems: "center", justifyContent: "center", background: "#C8102E", borderRadius: "11px 0 0 11px", fontSize: 17 }}>🔍</div>
        <input ref={searchInputRef} value={search} onChange={e => setSearch(e.target.value)} placeholder="Search name or tag… (press / to focus)"
          style={{ width: "100%", padding: "13px 36px 13px 52px", background: T.bgInput, border: `2px solid ${T.border}`, borderRadius: 11, color: T.text, fontFamily: "Georgia,serif", fontSize: 13 }} />
        {search && <button onClick={() => setSearch("")} style={{ position: "absolute", right: 12, top: "50%", transform: "translateY(-50%)", background: "none", border: "none", color: T.textMuted, cursor: "pointer", fontSize: 18 }}>×</button>}
      </div>

      {/* ── Action toolbar: tools first, then count ── */}
      <div style={{ display: "flex", alignItems: "center", marginBottom: 14, flexWrap: "wrap", gap: 8 }}>
        {cans.length > 0 && (
          <button onClick={() => { const r = cans[Math.floor(Math.random() * cans.length)]; setModal({ can: r }); }} style={{ background: T.bgCard, border: `2px solid ${T.border}`, borderRadius: "999px", padding: "7px 14px", color: T.textMuted, fontFamily: "'Oswald',sans-serif", fontSize: 11, letterSpacing: "0.1em", cursor: "pointer" }}>{L.random}</button>
        )}
        {isAdmin && (
          <>
            <button onClick={() => setModal("bulk")} style={{ background: T.bgCard, border: `2px solid ${T.border}`, borderRadius: "999px", padding: "7px 14px", color: T.textMuted, fontFamily: "'Oswald',sans-serif", fontSize: 11, letterSpacing: "0.1em", cursor: "pointer" }}>{L.bulk}</button>
            <button onClick={() => setModal("bulktag")} style={{ background: T.bgCard, border: `2px solid ${T.border}`, borderRadius: "999px", padding: "7px 14px", color: T.textMuted, fontFamily: "'Oswald',sans-serif", fontSize: 11, letterSpacing: "0.1em", cursor: "pointer" }}>{L.bulkTags}</button>
            <button onClick={() => setModal("colors")} style={{ background: T.bgCard, border: `2px solid ${T.border}`, borderRadius: "999px", padding: "7px 14px", color: T.textMuted, fontFamily: "'Oswald',sans-serif", fontSize: 11, letterSpacing: "0.1em", cursor: "pointer" }}>{L.colors}</button>
            <button onClick={() => setModal("recomputeColors")} style={{ background: T.bgCard, border: `2px solid ${T.border}`, borderRadius: "999px", padding: "7px 14px", color: T.textMuted, fontFamily: "'Oswald',sans-serif", fontSize: 11, letterSpacing: "0.1em", cursor: "pointer" }}>{L.recomputeColors}</button>
            <button onClick={() => setModal("duplicates")} title="Scan for duplicate cans (shortcut: D)" style={{ background: duplicateGroups.length > 0 ? "#FF6B0022" : T.bgCard, border: `2px solid ${duplicateGroups.length > 0 ? "#FF6B00" : T.border}`, borderRadius: "999px", padding: "7px 14px", color: duplicateGroups.length > 0 ? "#FF6B00" : T.textMuted, fontFamily: "'Oswald',sans-serif", fontSize: 11, letterSpacing: "0.1em", cursor: "pointer" }}>
              🔎 DUPLICATES{duplicateGroups.length > 0 ? ` (${duplicateGroups.length})` : ""}
            </button>
            <button onClick={() => setModal("add")} style={{ background: "#C8102E", border: "none", borderRadius: "999px", padding: "7px 16px", color: "#fff", fontFamily: "'Oswald',sans-serif", fontSize: 11, fontWeight: 700, letterSpacing: "0.1em", cursor: "pointer" }}>{L.addCan}</button>
          </>
        )}
        <span style={{ marginLeft: "auto", fontFamily: "'Oswald',sans-serif", fontSize: 10, color: T.textMuted, letterSpacing: "0.15em" }}>
          {allFiltered.length === mainTotal ? L.cansInVault(mainTotal) : L.showingOf(allFiltered.length, mainTotal)}
        </span>
        {(activeTags.length > 0 || activeCountry) && (
          <button onClick={() => { setActiveTags([]); setActiveCountry(null); }} style={{ background: "none", border: "none", color: T.textFaint, fontFamily: "'Oswald',sans-serif", fontSize: 10, cursor: "pointer", textDecoration: "underline" }}>{L.clearFilters}</button>
        )}
      </div>

      {/* ── Tag filters ── */}
      <div data-tut="tag-filter">
        <TagFilterPanel T={T} L={L} allTagsRaw={allTagsRaw} tagSearch={tagSearch} setTagSearch={setTagSearch}
          activeTags={activeTags} setActiveTags={setActiveTags} brandTags={brandTags} sizeTags={sizeTags}
          allTags={allTags} tagCounts={tagCounts} tagSortMode={tagSortMode} setTagSortMode={setTagSortMode} />
      </div>

      {/* ── Country filter ── */}
      <CountryFilterPanel T={T} L={L} allCountries={allCountries} items={cans} activeCountry={activeCountry} setActiveCountry={setActiveCountry} />

      {/* ── Sort + view ── */}
      <div data-tut="sort-bar">
        {colorUi && (
          <>
            <button onClick={() => setColorPanelOpen(o => !o)} style={{ position: "fixed", right: 16, bottom: 16, zIndex: 900, padding: "10px 16px", borderRadius: 999, background: "#C8102E", color: "#fff", border: "none", cursor: "pointer", fontFamily: "'Oswald',sans-serif", fontSize: 12, fontWeight: 700, letterSpacing: "0.1em", boxShadow: "0 6px 20px #C8102E55" }}>
              🎨 {colorPanelOpen ? "HIDE COLOUR" : "COLOUR SETTINGS"}
            </button>
            {colorPanelOpen && (
              <div style={{ position: "fixed", right: 16, bottom: 70, width: "min(380px, calc(100vw - 32px))", maxHeight: "70vh", overflowY: "auto", zIndex: 899, background: T.bg, border: `2px solid ${T.border}`, borderRadius: 14, boxShadow: "0 12px 40px #00000066", padding: 12 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                  <span style={{ fontFamily: "'Oswald',sans-serif", fontSize: 11, letterSpacing: "0.15em", color: "#C8102E" }}>COLOUR SORT</span>
                  <button onClick={() => setColorPanelOpen(false)} aria-label="Close" style={{ background: "none", border: "none", color: T.textMuted, fontSize: 18, cursor: "pointer", lineHeight: 1 }}>×</button>
                </div>
                <ColorSortControls T={T} controls={colorUi} />
              </div>
            )}
          </>
        )}
        <SortBar sort={sort} setSort={setSort} viewMode={viewMode} setViewMode={setViewMode} T={T} L={L} />
      </div>
      </div>

      {/* Grid / Tile — Ctrl/Cmd + scroll to zoom. Each grid mode is a fixed column count
          (4 / 3 / 2 per row) so the zoom levels are always visually distinct. */}
      <div onWheel={makeGridZoomWheelHandler(viewMode, setViewMode)}>
      {/* ── Not emptied yet (tagged SHELF_TAG) ── */}
      {(isAdmin || shelfFiltered.length > 0) && (
        <section style={{ marginBottom: 24, paddingBottom: 24, borderBottom: `2px solid ${T.border}` }}>
          <div style={{ maxWidth: 1100, margin: "0 auto 12px", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, borderBottom: `2px solid ${T.border}`, paddingBottom: 8 }}>
            <h2 style={{ fontFamily: "'Oswald',sans-serif", fontSize: 14, letterSpacing: "0.15em", color: "#C8102E" }}>{L.shelfTitle} ({shelfFiltered.length})</h2>
            {isAdmin && (
              <button onClick={() => setModal("addShelf")} style={{ background: "#C8102E", border: "none", borderRadius: "999px", padding: "7px 16px", color: "#fff", fontFamily: "'Oswald',sans-serif", fontSize: 11, fontWeight: 700, letterSpacing: "0.1em", cursor: "pointer" }}>{L.addCan}</button>
            )}
          </div>
          {renderCans(shelfFiltered)}
        </section>
      )}

      {allFiltered.length > 0 ? renderCans(allFiltered) : shelfFiltered.length === 0 && (
        <div style={{ textAlign: "center", padding: "50px 0" }}>
          <div style={{ fontSize: 48, marginBottom: 10 }}>🫙</div>
          <p style={{ fontFamily: "'Playfair Display',serif", color: T.textMuted, fontSize: 18, fontStyle: "italic" }}>{L.noCansFound}</p>
        </div>
      )}

      </div>

      {/* Modals */}
      {modal === "add" && <AddEditModal T={T} onSave={can => saveCan(can)} onClose={() => setModal(null)} allTags={allTagsRaw} existingCans={cans} />}
      {modal === "addShelf" && <AddEditModal T={T} initial={{ tags: [SHELF_TAG] }} onSave={can => saveCan(can)} onClose={() => setModal(null)} allTags={allTagsRaw} existingCans={cans} />}
      {modal === "bulk" && <BulkUploadModal T={T} folder="collection" allTags={allTagsRaw} existingCans={cans} onDelete={removeCan} onSave={async (can) => { await saveCan(can, { closeModal: false, refetch: false }); }} onClose={() => setModal(null)} />}
      {modal === "bulktag" && <BulkTagModal T={T} cans={cans} onSave={async (updatedCans) => { for (const c of updatedCans) { await db.upsertCan(c).catch(console.error); } const rows = await db.getCans().catch(() => null); if (rows) setCans(rows.map(db.rowToCan)); setModal(null); }} onClose={() => setModal(null)} />}
      {modal === "colors" && <TagColorModal T={T} allTags={allTagsRaw} customColors={customColors} tagRoles={tagRoles} onSave={(colors, roles) => { setCustomColors(colors); setTagRoles(roles); }} onClose={() => setModal(null)} />}
      {modal === "recomputeColors" && <RecomputeColorsModal T={T} cans={cans} onSaveCan={can => saveCan(can, { closeModal: false, refetch: false })} onClose={() => setModal(null)} />}
      {modal === "duplicates" && <DuplicateScanModal T={T} cans={cans} onDeleteCan={removeCan} onClose={closeDuplicatesModal} />}
      {modal?.can && !modal.edit && (
        <DetailModal T={T} can={modal.can} isAdmin={isAdmin} customColors={customColors}
          onDelete={id => { removeCan(id); setModal(null); }}
          onEdit={() => setModal({ can: modal.can, edit: true })}
          onDuplicate={can => { saveCan({ ...can, id: Date.now().toString(), name: can.name + " (copy)", addedAt: Date.now() }); setModal(null); }}
          onCountryExpanded={async updated => {
            if (db.isConfigured()) await db.upsertCan(updated).catch(console.error);
            setCans(p => p.map(c => c.id === updated.id ? updated : c));
          }}
          onPrev={() => {
            const list = shelfFiltered.some(c => c.id === modal.can.id) ? shelfFiltered : allFiltered;
            const idx = list.findIndex(c => c.id === modal.can.id);
            if (idx > 0) setModal({ can: list[idx - 1] });
          }}
          onNext={() => {
            const list = shelfFiltered.some(c => c.id === modal.can.id) ? shelfFiltered : allFiltered;
            const idx = list.findIndex(c => c.id === modal.can.id);
            if (idx >= 0 && idx < list.length - 1) setModal({ can: list[idx + 1] });
          }}
          onClose={() => setModal(null)} />
      )}
      {modal?.can && modal.edit && (
        <AddEditModal T={T} initial={modal.can} onSave={saveCan} onClose={() => setModal(null)} allTags={allTagsRaw} />
      )}
      </>}
    </div>
  );
}

function GridCard({ can, i, T, onClick, pinned, onPin, customColors = {}, hideLabel = false, tut = false }) {
  const color = getCanColor(can.tags, customColors);
  // In 5-per-row (hideLabel) mode, drop the card border/shadow/radius entirely for a
  // cleaner, more compact icon-grid look — just the can image on a plain background.
  const cardStyle = hideLabel
    ? { background: "transparent", border: "none", borderRadius: 6, overflow: "hidden", display: "flex", flexDirection: "column", cursor: "pointer", animation: `popIn 0.3s cubic-bezier(.34,1.56,.64,1) ${i * 0.04}s both`, boxShadow: "none", transition: "transform 0.18s cubic-bezier(.34,1.56,.64,1)" }
    : { background: "#ffffff", border: `2px solid ${pinned ? "#C8102E88" : "#e8e0d8"}`, borderRadius: 14, overflow: "hidden", display: "flex", flexDirection: "column", cursor: "pointer", animation: `popIn 0.3s cubic-bezier(.34,1.56,.64,1) ${i * 0.04}s both`, boxShadow: "0 2px 8px #0000000a", transition: "transform 0.22s cubic-bezier(.34,1.56,.64,1),box-shadow 0.22s,border-color 0.18s" };
  return (
    <div data-tut={tut ? "can-card" : undefined} onClick={onClick} style={cardStyle}
      onMouseEnter={e => { e.currentTarget.style.transform = hideLabel ? "scale(1.06)" : "translateY(-5px) rotate(-1deg)"; if (!hideLabel) { e.currentTarget.style.borderColor = "#C8102E"; e.currentTarget.style.boxShadow = "0 12px 30px #00000022"; } }}
      onMouseLeave={e => { e.currentTarget.style.transform = ""; if (!hideLabel) { e.currentTarget.style.borderColor = pinned ? "#C8102E88" : T.border; e.currentTarget.style.boxShadow = "0 3px 12px #00000010,0 1px 0 #fff inset"; } }}>
      <div style={{ width: "100%", aspectRatio: "3/4", background: hideLabel ? "transparent" : "#f8f6f3", display: "flex", alignItems: "center", justifyContent: "center", position: "relative", overflow: "hidden" }}>
        {onPin && (
          <button onClick={e => { e.stopPropagation(); onPin(); }} style={{ position: "absolute", top: 6, left: 6, background: pinned ? "#C8102E" : "#00000044", border: "none", borderRadius: "50%", width: 24, height: 24, cursor: "pointer", fontSize: 11, zIndex: 2, display: "flex", alignItems: "center", justifyContent: "center", color: "#fff" }}>
            {pinned ? "📌" : "📍"}
          </button>
        )}
        <div style={{ width: "55%", height: "80%", position: "relative" }}>
          {can.image ? <img src={can.image} alt={can.name} style={{ width: "100%", height: "100%", objectFit: "contain" }} /> : <CanSvg color={color} name={can.name} />}
        </div>
      </div>
      {!hideLabel && (
        <div style={{ padding: "8px 10px", borderTop: `1px solid ${T.border}` }}>
          <div style={{ fontFamily: "'Fjalla One',sans-serif", fontWeight: 400, fontSize: 13, letterSpacing: "0.03em", color: T.text, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", textAlign: "center" }}>{can.name}</div>
        </div>
      )}
    </div>
  );
}

// Collage view: cans laid out in justified ROWS (like a photo wall) — every row
// has the same height and fills the full width, cans touch with no gaps/cards.
// Uses each image's natural aspect ratio (cached) for flex-grow/basis.
const _collageAspect = new Map();
function CollageCard({ item, i, T, onClick, pinned, onPin, customColors = {}, isWish = false, rowH = 160 }) {
  const color = getCanColor(item.tags, customColors);
  const [asp, setAsp] = useState(() => _collageAspect.get(item.image) || 0.6);
  return (
    <div onClick={onClick} title={item.name}
      style={{ position: "relative", flexGrow: asp * 100, flexBasis: asp * rowH, minWidth: 0, cursor: "pointer", animation: `popIn 0.3s ease ${Math.min(i, 40) * 0.015}s both`, transition: "transform 0.15s", zIndex: 0 }}
      onMouseEnter={e => { e.currentTarget.style.transform = "scale(1.12)"; e.currentTarget.style.zIndex = 5; }}
      onMouseLeave={e => { e.currentTarget.style.transform = ""; e.currentTarget.style.zIndex = 0; }}>
      {onPin && (
        <button onClick={e => { e.stopPropagation(); onPin(); }} style={{ position: "absolute", top: 3, left: 3, background: pinned ? "#C8102E" : "#00000044", border: "none", borderRadius: "50%", width: 20, height: 20, cursor: "pointer", fontSize: 9, zIndex: 2, display: "flex", alignItems: "center", justifyContent: "center", color: "#fff" }}>
          {pinned ? "📌" : "📍"}
        </button>
      )}
      <div style={{ width: "100%", opacity: isWish ? 0.75 : 1, filter: isWish ? "grayscale(30%)" : "none" }}>
        {item.image
          ? <img src={item.image} alt={item.name} loading="lazy"
              onLoad={e => { const r = e.target.naturalWidth / e.target.naturalHeight; if (r && Math.abs(r - asp) > 0.01) { _collageAspect.set(item.image, r); setAsp(r); } }}
              style={{ width: "100%", height: "auto", display: "block" }} />
          : <div style={{ aspectRatio: "3/5" }}><CanSvg color={color} name={item.name} /></div>}
      </div>
    </div>
  );
}

function TileCard({ can, i, T, onClick, pinned, onPin, customColors = {}, tut = false }) {
  const color = getCanColor(can.tags, customColors);
  return (
    <div data-tut={tut ? "can-card" : undefined} onClick={onClick} style={{ background: T.bgCard, border: `2px solid ${T.border}`, borderRadius: 11, padding: "10px 14px", display: "flex", alignItems: "center", gap: 14, cursor: "pointer", animation: `popIn 0.25s ease ${i * 0.03}s both`, transition: "border-color 0.15s,box-shadow 0.15s", boxShadow: "0 2px 8px #00000010" }}
      onMouseEnter={e => { e.currentTarget.style.borderColor = color; e.currentTarget.style.boxShadow = `0 4px 18px ${color}28`; }}
      onMouseLeave={e => { e.currentTarget.style.borderColor = T.border; e.currentTarget.style.boxShadow = "0 2px 8px #00000010"; }}>
      <div style={{ width: 42, height: 62, flexShrink: 0, position: "relative", display: "flex", alignItems: "center", justifyContent: "center" }}>
        {can.avgColor && (
          <div style={{ position: "absolute", inset: -8, borderRadius: "50%", background: can.avgColor, filter: "blur(9px)", opacity: 0.6, zIndex: 0 }} />
        )}
        <div style={{ position: "relative", zIndex: 1, width: "100%", height: "100%", display: "flex", alignItems: "center", justifyContent: "center" }}>
          {can.image ? <img src={can.image} alt={can.name} style={{ width: "100%", height: "100%", objectFit: "contain", borderRadius: 4 }} /> : <CanSvg color={color} name={can.name} />}
        </div>
      </div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontFamily: "'Fjalla One',sans-serif", fontWeight: 400, fontSize: 16, letterSpacing: "0.03em", color: T.text, marginBottom: 4, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{can.name}</div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 3 }}>
          {can.tags.slice(0, 5).map(t => <TagPill key={t} tag={t} T={T} />)}
          {can.tags.length > 5 && <span style={{ fontSize: 9, color: T.textFaint, fontFamily: "'Oswald',sans-serif" }}>+{can.tags.length - 5}</span>}
        </div>
      </div>
      <div style={{ color: T.textFaint, fontSize: 10, fontFamily: "'Oswald',sans-serif", letterSpacing: "0.1em", flexShrink: 0 }}>
        {can.dateUnknown ? "?" : fmtDateShort(can.addedAt)}
      </div>
      <div style={{ color: T.border, fontSize: 16 }}>›</div>
    </div>
  );
}

// ─── WISHLIST PAGE ────────────────────────────────────────────────────────────

function WishlistPage({ T, L, isAdmin }) {
  const [wishes, setWishes] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const location = useLocation();
  const navigate = useNavigate();

  const searchParams = new URLSearchParams(location.search);
  const [sort, setSort] = useState(searchParams.get("sort") || "newest");
  const [viewMode, setViewMode] = useState(() => { const v = searchParams.get("view"); return v === "grid" ? "grid3" : (v || "grid3"); });
  const isMobile = useIsMobile();
  const [activeTags, setActiveTags] = useState(() => { const t = searchParams.get("tag"); return t ? t.split(",").filter(Boolean) : []; });
  const [activeCountry, setActiveCountry] = useState(searchParams.get("country") || null);
  const [modal, setModal] = useState(null);

  useEffect(() => {
    const p = new URLSearchParams();
    if (activeTags.length > 0) p.set("tag", activeTags.join(","));
    if (sort !== "newest") p.set("sort", sort);
    if (viewMode !== "grid3") p.set("view", viewMode);
    if (activeCountry) p.set("country", activeCountry);
    const qs = p.toString();
    navigate(qs ? `/wishlist?${qs}` : "/wishlist", { replace: true });
  }, [activeTags, sort, viewMode, activeCountry]);

  const [pinnedWishes, setPinnedWishes] = useState([]);

  const togglePinWish = async (id) => {
    const was = pinnedWishes.includes(id);
    setPinnedWishes(p => was ? p.filter(x => x !== id) : [...p, id]);
    if (db.isConfigured()) {
      try { was ? await db.unpinItem(id, "wish") : await db.pinItem(id, "wish"); }
      catch { setPinnedWishes(p => was ? [...p, id] : p.filter(x => x !== id)); }
    }
  };

  useEffect(() => {
    if (!db.isConfigured()) { setWishes(SAMPLE_WISHLIST); setLoading(false); return; }
    db.getWishlist().then(rows => {
      setWishes(rows.map(db.rowToWish));
      setLoading(false);
      // Load pinned separately — non-fatal if table doesn't exist yet
      db.getPinned().then(pinnedRows => {
        setPinnedWishes(pinnedRows.filter(r => r.type === "wish").map(r => r.can_id));
      }).catch(() => {});
      // Load tag colors/roles from Supabase — non-fatal if table doesn't exist yet.
      // Same fix as CollectionPage: keeps Brand/Size tag sections in sync across
      // every device/browser instead of relying on this device's localStorage.
      db.getTagMeta().then(meta => {
        setCustomColors(meta.colors);
        setTagRoles(meta.roles);
        saveCustomColors(meta.colors);
        saveTagRoles(meta.roles);
      }).catch(() => {});
    }).catch(err => {
      console.error("CanVault: failed to load wishlist from Supabase —", err);
      setLoadError(err.message || String(err));
      setWishes(SAMPLE_WISHLIST); setLoading(false);
    });
  }, []);

  const [tagSearch, setTagSearch] = useState("");
  const [tagRoles, setTagRoles] = useState(() => loadTagRoles());
  const [customColors, setCustomColors] = useState(() => loadCustomColors());
  // Narrow tag options to only tags that co-occur with the wishes matching the currently active tags.
  const { allTagsRaw, tagCounts, allTags, brandTags, sizeTags } = useTagFilterPipeline(wishes, { activeTags, tagRoles, customColors, tagSearch });

  // All unique countries that have been filled in
  const allCountries = useMemo(
    () => [...new Set(wishes.flatMap(w => w.countries || []).filter(Boolean))].sort(),
    [wishes]
  );

  const sorted = useMemo(() => {
    const wishFiltered = wishes.filter(w => {
      const tagMatch = activeTags.length === 0 || activeTags.every(t => w.tags.includes(t));
      const countryMatch = !activeCountry || (w.countries || []).includes(activeCountry);
      return tagMatch && countryMatch;
    });
    return [
      ...wishFiltered.filter(w => pinnedWishes.includes(w.id)),
      ...sortCans(wishFiltered.filter(w => !pinnedWishes.includes(w.id)), sort, tagRoles),
    ];
  }, [wishes, activeTags, activeCountry, pinnedWishes, sort, tagRoles]);

  const saveWish = async w => {
    if (db.isConfigured()) {
      await db.upsertWish(w).catch(console.error);
      const rows = await db.getWishlist().catch(() => null);
      if (rows) setWishes(rows.map(db.rowToWish));
    } else {
      setWishes(p => p.find(x => x.id === w.id) ? p.map(x => x.id === w.id ? w : x) : [w, ...p]);
    }
    setModal(null);
  };

  const removeWish = async id => {
    const wish = wishes.find(w => w.id === id);
    if (db.isConfigured()) await db.deleteWish(id).catch(console.error);
    if (wish?.image && wish.image.startsWith("http")) await deleteFromBlob(wish.image);
    setWishes(p => p.filter(w => w.id !== id));
  };

  const activeFilters = activeTags.length + (activeCountry ? 1 : 0);

  return (
    <div>
      <div style={{ maxWidth: 1100, margin: "0 auto" }}>
      <div style={{ background: "#f0ece6", border: `2px solid ${T.border}`, borderRadius: 12, padding: "16px 20px", marginBottom: 20, display: "flex", alignItems: "center", gap: 14 }}>
        <div style={{ fontSize: 36 }}>⭐</div>
        <div>
          <div style={{ fontFamily: "'Playfair Display',serif", fontSize: 18, color: T.text, fontWeight: 700 }}>{L.wishlistTitle}</div>
          <div style={{ fontFamily: "'Oswald',sans-serif", fontSize: 10, color: T.textMuted, letterSpacing: "0.15em", marginTop: 2 }}>{L.wishlistSub} · {wishes.length}</div>
        </div>
      </div>
      </div>

      {loading ? <LoadingSpinner T={T} /> : <>
      {/* Controls stay at a comfortable reading width even when the page itself goes full-bleed */}
      <div style={{ maxWidth: 1100, margin: "0 auto" }}>
      {db.isConfigured() && loadError && (
        <div style={{ background: "#C8102E22", border: "2px solid #C8102E", borderRadius: 10, padding: "10px 14px", marginBottom: 14, fontFamily: "'Oswald',sans-serif", fontSize: 10, color: "#C8102E", letterSpacing: "0.05em" }}>
          ⚠️ COULDN'T LOAD YOUR WISHLIST FROM SUPABASE — showing sample data instead. <span style={{ fontFamily: "monospace", letterSpacing: "normal", opacity: 0.8 }}>{loadError}</span>
        </div>
      )}
      {/* ── Tag filter ── */}
      <TagFilterPanel T={T} L={L} allTagsRaw={allTagsRaw} tagSearch={tagSearch} setTagSearch={setTagSearch}
        activeTags={activeTags} setActiveTags={setActiveTags} brandTags={brandTags} sizeTags={sizeTags}
        allTags={allTags} tagCounts={tagCounts} />

      {/* ── Country filter ── */}
      <CountryFilterPanel T={T} L={L} allCountries={allCountries} items={wishes} activeCountry={activeCountry} setActiveCountry={setActiveCountry} />

      {/* ── Sort + view ── */}
      <SortBar sort={sort} setSort={setSort} viewMode={viewMode} setViewMode={setViewMode} T={T} L={L} />

      <div style={{ display: "flex", alignItems: "center", marginBottom: 14, flexWrap: "wrap", gap: 8 }}>
        {isAdmin && <button onClick={() => setModal("add")} style={{ background: "#C8102E", border: "none", borderRadius: "999px", padding: "7px 16px", color: "#fff", fontFamily: "'Oswald',sans-serif", fontSize: 11, fontWeight: 700, letterSpacing: "0.1em", cursor: "pointer" }}>{L.addWish}</button>}
        <span style={{ marginLeft: "auto", fontFamily: "'Oswald',sans-serif", fontSize: 10, color: T.textMuted, letterSpacing: "0.15em" }}>
          {sorted.length === wishes.length ? L.wishCount(wishes.length) : L.showingOf(sorted.length, wishes.length)}
        </span>
        {activeFilters > 0 && (
          <button onClick={() => { setActiveTags([]); setActiveCountry(null); }} style={{ background: "none", border: "none", color: T.textFaint, fontFamily: "'Oswald',sans-serif", fontSize: 10, cursor: "pointer", textDecoration: "underline", letterSpacing: "0.1em" }}>{L.clearFilters}</button>
        )}
      </div>
      </div>

      {sorted.length === 0 ? (
        <div style={{ textAlign: "center", padding: "50px 0" }}>
          <div style={{ fontSize: 48, marginBottom: 10 }}>⭐</div>
          <p style={{ fontFamily: "'Playfair Display',serif", color: T.textMuted, fontSize: 18, fontStyle: "italic" }}>
            {activeFilters > 0 ? L.noWishesFiltered : L.noWishes}
          </p>
          {isAdmin && activeFilters === 0 && <p style={{ fontFamily: "Georgia,serif", color: T.textFaint, fontSize: 12, marginTop: 6 }}>{L.noWishesHint}</p>}
        </div>
      ) : (
      <div onWheel={makeGridZoomWheelHandler(viewMode, setViewMode)}>
      {viewMode === "tile" ? (
        <div style={{ maxWidth: 1100, margin: "0 auto", display: "flex", flexDirection: "column", gap: 8 }}>
          {sorted.map((w, i) => <WishTileCard key={w.id} wish={w} i={i} T={T} onClick={() => setModal({ wish: w })} pinned={pinnedWishes.includes(w.id)} onPin={isAdmin ? () => togglePinWish(w.id) : null} />)}
        </div>
      ) : (
        <div style={viewMode === "collage" ? { display: "flex", flexWrap: "wrap", gap: 0 } : { display: "grid", gridTemplateColumns: gridColumnsFor(viewMode, isMobile), gap: viewMode === "grid4" ? 2 : viewMode === "grid3" ? 3 : 4 }}>
          {sorted.map((w, i) => viewMode === "collage"
            ? <CollageCard key={w.id} item={w} i={i} T={T} isWish onClick={() => setModal({ wish: w })} pinned={pinnedWishes.includes(w.id)} onPin={isAdmin ? () => togglePinWish(w.id) : null} rowH={isMobile ? 100 : 160} />
            : <WishGridCard key={w.id} wish={w} i={i} T={T} hideLabel={viewMode === "grid4"} onClick={() => setModal({ wish: w })} pinned={pinnedWishes.includes(w.id)} onPin={isAdmin ? () => togglePinWish(w.id) : null} />)}
          {viewMode === "collage" && <div style={{ flexGrow: 9999 }} />}
        </div>
      )}
      </div>
      )}

      {modal === "add" && <AddEditModal T={T} extraFields={["note"]} folder="wishlist" onSave={saveWish} onClose={() => setModal(null)} allTags={allTagsRaw} existingCans={wishes} />}
      {modal?.wish && !modal.edit && (
        <WishDetailModal T={T} wish={modal.wish} isAdmin={isAdmin}
          onDelete={id => { removeWish(id); setModal(null); }}
          onEdit={() => setModal({ wish: modal.wish, edit: true })}
          onCountryExpanded={async updated => {
            if (db.isConfigured()) await db.upsertWish(updated).catch(console.error);
            setWishes(p => p.map(w => w.id === updated.id ? updated : w));
          }}
          onMarkFound={async (wish) => {
            const newCan = { id: Date.now().toString(), name: wish.name, image: wish.image, avgColor: wish.avgColor || null, tags: wish.tags, note: wish.note, countries: wish.countries || [], addedAt: Date.now() };
            if (db.isConfigured()) await db.upsertCan(newCan).catch(console.error);
            removeWish(wish.id);
            setModal(null);
          }}
          onClose={() => setModal(null)} />
      )}
      {modal?.wish && modal.edit && (
        <AddEditModal T={T} initial={modal.wish} extraFields={["note"]} folder="wishlist" onSave={saveWish} onClose={() => setModal(null)} allTags={allTagsRaw} />
      )}
      </>}
    </div>
  );
}

function WishGridCard({ wish, i, T, onClick, pinned = false, onPin = null, hideLabel = false }) {
  const color = getCanColor(wish.tags);
  const cardStyle = hideLabel
    ? { background: "transparent", border: "none", borderRadius: 6, overflow: "hidden", display: "flex", flexDirection: "column", cursor: "pointer", animation: `popIn 0.3s cubic-bezier(.34,1.56,.64,1) ${i * 0.04}s both`, boxShadow: "none", transition: "transform 0.18s" }
    : { background: "#ffffff", border: `2px solid ${pinned ? "#C8102E88" : "#e8e0d8"}`, borderRadius: 14, overflow: "hidden", display: "flex", flexDirection: "column", cursor: "pointer", animation: `popIn 0.3s cubic-bezier(.34,1.56,.64,1) ${i * 0.04}s both`, boxShadow: "0 2px 8px #0000000a", transition: "transform 0.22s,box-shadow 0.22s,border-color 0.18s" };
  return (
    <div onClick={onClick} style={cardStyle}
      onMouseEnter={e => { e.currentTarget.style.transform = hideLabel ? "scale(1.06)" : "translateY(-5px)"; if (!hideLabel) { e.currentTarget.style.borderColor = "#C8102E"; e.currentTarget.style.boxShadow = "0 10px 26px #00000022"; } }}
      onMouseLeave={e => { e.currentTarget.style.transform = ""; if (!hideLabel) { e.currentTarget.style.borderColor = pinned ? "#C8102E88" : "#e8e0d8"; e.currentTarget.style.boxShadow = "0 2px 8px #0000000a"; } }}>
      <div style={{ position: "relative", width: "100%", aspectRatio: "3/4", background: hideLabel ? "transparent" : "#f8f6f3", display: "flex", alignItems: "center", justifyContent: "center", overflow: "hidden" }}>
        {onPin && <button onClick={e => { e.stopPropagation(); onPin(); }} style={{ position: "absolute", top: 6, left: 6, background: pinned ? "#C8102E" : "#00000033", border: "none", borderRadius: "50%", width: 24, height: 24, cursor: "pointer", fontSize: 11, zIndex: 2, display: "flex", alignItems: "center", justifyContent: "center", color: "#fff" }}>{pinned ? "📌" : "📍"}</button>}
        {!hideLabel && <div style={{ position: "absolute", top: 0, right: 10, background: "#C8102E", color: "#fff", fontSize: 8, fontFamily: "'Oswald',sans-serif", letterSpacing: "0.1em", padding: "2px 8px", borderRadius: "0 0 6px 6px" }}>WANT</div>}
        <div style={{ width: "55%", height: "80%", opacity: 0.8, filter: "grayscale(20%)", position: "relative" }}>
          {wish.image ? <img src={wish.image} alt={wish.name} style={{ width: "100%", height: "100%", objectFit: "contain" }} /> : <CanSvg color={color} name={wish.name} />}
        </div>
      </div>
      {!hideLabel && (
        <div style={{ padding: "8px 10px", borderTop: `1px solid ${T.border}` }}>
          <div style={{ fontFamily: "'Fjalla One',sans-serif", fontWeight: 400, fontSize: 13, letterSpacing: "0.03em", color: T.text, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", textAlign: "center" }}>{wish.name}</div>
        </div>
      )}
    </div>
  );
}

function WishTileCard({ wish, i, T, onClick, pinned = false, onPin = null }) {
  const color = getCanColor(wish.tags);
  return (
    <div onClick={onClick} style={{ background: "#ffffff", border: `1.5px solid ${pinned ? "#C8102E88" : "#e8e0d8"}`, borderRadius: 11, padding: "10px 14px", display: "flex", alignItems: "center", gap: 10, cursor: "pointer", animation: `popIn 0.25s ease ${i * 0.03}s both`, boxShadow: "0 2px 8px #0000000a", transition: "border-color 0.15s,box-shadow 0.15s" }}
      onMouseEnter={e => { e.currentTarget.style.borderColor = "#C8102E"; e.currentTarget.style.boxShadow = "0 4px 18px #C8102E22"; }}
      onMouseLeave={e => { e.currentTarget.style.borderColor = pinned ? "#C8102E88" : "#e8e0d8"; e.currentTarget.style.boxShadow = ""; }}>
      {onPin && <button onClick={e => { e.stopPropagation(); onPin(); }} style={{ flexShrink: 0, background: pinned ? "#C8102E" : "#e8e0d8", border: "none", borderRadius: "50%", width: 22, height: 22, cursor: "pointer", fontSize: 10, display: "flex", alignItems: "center", justifyContent: "center", color: pinned ? "#fff" : "#aaa" }}>{pinned ? "📌" : "📍"}</button>}
      <div style={{ width: 36, height: 56, flexShrink: 0, opacity: 0.75, filter: "grayscale(30%)" }}>
        {wish.image ? <img src={wish.image} alt={wish.name} style={{ width: "100%", height: "100%", objectFit: "contain", borderRadius: 4 }} /> : <CanSvg color={color} name={wish.name} />}
      </div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontFamily: "'Fjalla One',sans-serif", fontWeight: 400, fontSize: 16, letterSpacing: "0.03em", color: T.text, marginBottom: 2, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{wish.name}</div>
        {wish.note && <div style={{ fontFamily: "Georgia,serif", fontSize: 10, color: T.textMuted, fontStyle: "italic", marginBottom: 4 }}>"{wish.note}"</div>}
        <div style={{ display: "flex", gap: 3 }}>{wish.tags.slice(0, 4).map(t => <TagPill key={t} tag={t} T={T} />)}</div>
      </div>
      <div style={{ background: "#C8102E", color: "#fff", fontFamily: "'Oswald',sans-serif", fontSize: 8, letterSpacing: "0.1em", padding: "3px 8px", borderRadius: 5, flexShrink: 0 }}>WANT</div>
    </div>
  );
}

function WishDetailModal({ T, wish, isAdmin, onDelete, onEdit, onClose, onMarkFound, onCountryExpanded }) {
  const color = getCanColor(wish.tags);
  const [foundMode, setFoundMode] = useState(false);
  const [newImage, setNewImage] = useState(null);
  const [uploading, setUploading] = useState(false);
  const [cropSrc, setCropSrc] = useState(null);
  const fileRef = useRef();

  useEffect(() => {
    if (!wish.countries?.length) return;
    const expanded = wish.countries.map(c => resolveCountry(c)?.name || c);
    const changed = expanded.some((e, i) => e !== wish.countries[i]);
    if (changed) onCountryExpanded?.({ ...wish, countries: expanded });
  }, [wish.id]);

  const resolvedCountries = wish.countries?.map(c => resolveCountry(c)).filter(Boolean) || [];

  const handleFoundFile = (f) => {
    if (!f || !f.type.startsWith("image/")) return;
    setCropSrc(URL.createObjectURL(f));
  };

  const handleCropped = async (croppedFile) => {
    setCropSrc(null);
    setUploading(true);
    try {
      const compressed = await compressCanPhoto(croppedFile);
      const res = await fetch("/api/upload", {
        method: "POST",
        headers: { "Content-Type": "image/jpeg", "x-filename": `collection/${Date.now()}.jpg`, "x-canvault-auth": atob(_PH) },
        body: compressed,
      });
      if (res.ok) { const { url } = await res.json(); setNewImage(url); }
      else { const r = new FileReader(); r.onload = e => setNewImage(e.target.result); r.readAsDataURL(croppedFile); }
    } catch { const r = new FileReader(); r.onload = e => setNewImage(e.target.result); r.readAsDataURL(croppedFile); }
    setUploading(false);
  };

  if (cropSrc) return <CropModal src={cropSrc} T={T} quality={0.85} targetKB={150} onCrop={handleCropped} onCancel={() => setCropSrc(null)} />;

  return (
    <ModalShell onClose={onClose} T={T}>
      <div style={{ textAlign: "center" }}>
        <div style={{ fontFamily: "'Oswald',sans-serif", fontSize: 9, color: "#C8102E", letterSpacing: "0.2em", marginBottom: 10 }}>★ ON MY WISHLIST ★</div>
        <div style={{ width: 80, height: 120, margin: "0 auto 14px", opacity: 0.8, filter: "grayscale(20%) drop-shadow(0 6px 14px #00000022)" }}>
          {wish.image ? <img src={wish.image} alt={wish.name} style={{ width: "100%", height: "100%", objectFit: "contain", borderRadius: 10 }} /> : <CanSvg color={color} name={wish.name} />}
        </div>
        <div style={{ display: "inline-block", background: "#C8102E", color: "#fff", fontFamily: "'Fjalla One',sans-serif", fontWeight: 400, letterSpacing: "0.04em", fontSize: 24, padding: "6px 20px", borderRadius: "999px", marginBottom: 8 }}>{wish.name}</div>
        {resolvedCountries.length > 0 && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, justifyContent: "center", marginBottom: 8 }}>
            {resolvedCountries.map((rc, i) => (
              <span key={i} style={{ display: "inline-flex", alignItems: "center", fontFamily: "Georgia,serif", fontSize: 12, color: T.textMuted }}>
                <FlagImg iso2={rc.iso2} name={rc.name} />{rc.name}
              </span>
            ))}
          </div>
        )}
        {wish.note && <p style={{ fontFamily: "Georgia,serif", color: T.textMuted, fontSize: 12, fontStyle: "italic", margin: "10px 0", padding: "8px 14px", background: T.bgInput, borderRadius: 8, border: `1px solid ${T.border}` }}>"{wish.note}"</p>}
        <div style={{ display: "flex", flexWrap: "wrap", gap: 5, justifyContent: "center", marginTop: 10, marginBottom: 16 }}>
          {wish.tags.map(t => <TagPill key={t} tag={t} T={T} />)}
        </div>
        {isAdmin && (
          <div style={{ display: "flex", gap: 8, justifyContent: "center", flexWrap: "wrap" }}>
            {!foundMode ? (
              <>
                <button onClick={() => setFoundMode(true)} style={{ background: "#22C55E", border: "none", borderRadius: 9, padding: "9px 16px", color: "#fff", fontFamily: "'Oswald',sans-serif", fontSize: 11, fontWeight: 700, letterSpacing: "0.1em", cursor: "pointer" }}>✅ FOUND IT!</button>
                <button onClick={onEdit} style={{ background: T.bgInput, border: `2px solid ${T.border}`, borderRadius: 9, padding: "9px 16px", color: T.textMuted, fontFamily: "'Oswald',sans-serif", fontSize: 11, letterSpacing: "0.1em", cursor: "pointer" }}>EDIT</button>
                <button onClick={() => { onDelete(wish.id); onClose(); }} style={{ background: "transparent", border: "2px solid #C8102E66", borderRadius: 9, padding: "9px 16px", color: "#C8102E", fontFamily: "'Oswald',sans-serif", fontSize: 11, letterSpacing: "0.1em", cursor: "pointer" }}>REMOVE</button>
              </>
            ) : (
              <div style={{ width: "100%", background: T.bgInput, border: `2px solid #22C55E44`, borderRadius: 12, padding: "14px 16px" }}>
                <p style={{ fontFamily: "'Oswald',sans-serif", fontSize: 9, color: "#22C55E", letterSpacing: "0.2em", marginBottom: 10 }}>🎉 FOUND IT! REPLACE PHOTO?</p>
                {uploading ? (
                  <p style={{ fontFamily: "'Oswald',sans-serif", fontSize: 10, color: T.textMuted, textAlign: "center" }}>⏳ UPLOADING…</p>
                ) : newImage ? (
                  <div style={{ textAlign: "center", marginBottom: 10 }}>
                    <img src={newImage} alt="" style={{ height: 80, borderRadius: 8, objectFit: "contain" }} />
                    <button onClick={() => setNewImage(null)} style={{ display: "block", margin: "6px auto 0", background: "none", border: "none", color: T.textMuted, fontFamily: "'Oswald',sans-serif", fontSize: 9, cursor: "pointer", textDecoration: "underline" }}>CHANGE</button>
                  </div>
                ) : (
                  <label style={{ display: "block", padding: "10px", background: T.bgCard, border: `2px dashed ${T.border}`, borderRadius: 9, textAlign: "center", cursor: "pointer", marginBottom: 10 }}>
                    <input ref={fileRef} type="file" accept="image/*" style={{ display: "none" }} onChange={e => handleFoundFile(e.target.files[0])} />
                    <span style={{ fontFamily: "'Oswald',sans-serif", fontSize: 9, color: T.textMuted, letterSpacing: "0.1em" }}>📸 TAP TO ADD NEW PHOTO</span>
                  </label>
                )}
                <div style={{ display: "flex", gap: 8 }}>
                  <button onClick={() => setFoundMode(false)} style={{ flex: 1, padding: "9px", background: T.bgCard, border: `2px solid ${T.border}`, borderRadius: 9, color: T.textMuted, fontFamily: "'Oswald',sans-serif", fontSize: 10, letterSpacing: "0.1em", cursor: "pointer" }}>CANCEL</button>
                  <button onClick={() => { onMarkFound({ ...wish, image: newImage || wish.image }); onClose(); }}
                    style={{ flex: 2, padding: "9px", background: "#22C55E", border: "none", borderRadius: 9, color: "#fff", fontFamily: "'Oswald',sans-serif", fontSize: 11, fontWeight: 700, letterSpacing: "0.1em", cursor: "pointer" }}>
                    ✅ MOVE TO COLLECTION
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </ModalShell>
  );
}

// ─── CAN WALL PAGE ────────────────────────────────────────────────────────────

function CanWallPage({ T, L, isAdmin }) {
  const [photos, setPhotos] = useState([]);
  const [loading, setLoading] = useState(true);
  const [addModal, setAddModal] = useState(false);
  const [viewPhoto, setViewPhoto] = useState(null);
  const fileRef = useRef();
  const [drag, setDrag] = useState(false);
  const [newCaption, setNewCaption] = useState("");
  const [newImage, setNewImage] = useState(null);

  useEffect(() => {
    if (!db.isConfigured()) { setLoading(false); return; }
    db.getWallPhotos().then(rows => { setPhotos(rows.map(db.rowToPhoto)); setLoading(false); })
      .catch(() => setLoading(false));
  }, []);

  const [uploading, setUploading] = useState(false);
  const [uploadErr, setUploadErr] = useState("");
  const [cropSrc, setCropSrc] = useState(null);
  const [pendingEditFile, setPendingEditFile] = useState(null);

  const handleFile = (f) => {
    if (!f) return;
    const isImage = f.type.startsWith("image/") || f.name?.match(/\.(heic|heif)$/i);
    if (!isImage) return;
    setPendingEditFile(f);
    setCropSrc(URL.createObjectURL(f));
  };

  const handleCropped = async (croppedFile) => {
    setCropSrc(null);
    setUploading(true); setUploadErr("");
    try {
      // Upload directly from the browser to Vercel Blob storage using a short-lived
      // client token (see api/client-upload-token.mjs). This bypasses the serverless
      // function's ~4.5MB request-body limit entirely, so wall photos can keep full,
      // high-quality resolution instead of being squeezed down to dodge 413 errors.
      const { upload } = await import("@vercel/blob/client");
      const blob = await upload(`wall/${Date.now()}.jpg`, croppedFile, {
        access: "public",
        handleUploadUrl: "/api/client-upload-token",
        clientPayload: JSON.stringify({ auth: atob(_PH) }),
      });
      setNewImage(blob.url);
    } catch (err) {
      // Fallback: compress to a safe size and go through the regular server upload route
      try {
        const safeFile = await compressWallPhoto(croppedFile);
        const res = await fetch("/api/upload", {
          method: "POST",
          headers: { "Content-Type": "image/jpeg", "x-filename": `wall/${Date.now()}.jpg`, "x-canvault-auth": atob(_PH) },
          body: safeFile,
        });
        if (res.ok) { const { url } = await res.json(); setNewImage(url); }
        else throw new Error(`${res.status}`);
        setUploadErr(`⚠️ Direct upload failed (${err.message}) — used compressed fallback`);
      } catch (err2) {
        const r = new FileReader(); r.onload = e => setNewImage(e.target.result); r.readAsDataURL(croppedFile);
        setUploadErr(`⚠️ Blob upload failed (${err2.message}) — saved locally`);
      }
    } finally { setUploading(false); }
  };

  const addPhoto = async () => {
    if (!newImage) return;
    const photo = { id: Date.now().toString(), image: newImage, caption: newCaption.trim(), addedAt: Date.now() };
    if (db.isConfigured()) {
      await db.addWallPhoto(photo).catch(console.error);
      // Optimistic update — don't refetch, just prepend
      setPhotos(p => [photo, ...p]);
    } else {
      setPhotos(p => [photo, ...p]);
    }
    setNewImage(null); setNewCaption(""); setAddModal(false);
  };

  const removePhoto = async id => {
    const photo = photos.find(p => p.id === id);
    if (db.isConfigured()) await db.deleteWallPhoto(id).catch(console.error);
    if (photo?.image && photo.image.startsWith("http")) await deleteFromBlob(photo.image);
    setPhotos(p => p.filter(x => x.id !== id));
  };

  return (
    <div>
      <div style={{ background: "#f0ece6", border: `2px solid ${T.border}`, borderRadius: 12, padding: "16px 20px", marginBottom: 20, display: "flex", alignItems: "center", gap: 14 }}>
        <div style={{ fontSize: 36 }}>📸</div>
        <div>
          <div style={{ fontFamily: "'Playfair Display',serif", fontSize: 18, color: T.text, fontWeight: 700 }}>{L.canwallTitle}</div>
          <div style={{ fontFamily: "'Oswald',sans-serif", fontSize: 10, color: T.textMuted, letterSpacing: "0.15em", marginTop: 2 }}>{L.canWallSub} · {photos.length}</div>
        </div>
        {isAdmin && (
          <button onClick={() => setAddModal(true)} style={{ marginLeft: "auto", background: "#C8102E", border: "none", borderRadius: "999px", padding: "8px 18px", color: "#fff", fontFamily: "'Oswald',sans-serif", fontSize: 11, fontWeight: 700, letterSpacing: "0.1em", cursor: "pointer" }}>{L.addPhoto}</button>
        )}
      </div>

      {loading ? <LoadingSpinner T={T} /> : photos.length === 0 ? (
        <div style={{ textAlign: "center", padding: "50px 20px", border: `2px dashed ${T.border}`, borderRadius: 14, background: "#f0ece6" }}>
          <div style={{ fontSize: 52, marginBottom: 12 }}>🗄️</div>
          <p style={{ fontFamily: "'Playfair Display',serif", color: T.textMuted, fontSize: 20, fontStyle: "italic", marginBottom: 6 }}>{L.noWallPhotos}</p>
          {isAdmin
            ? <p style={{ fontFamily: "Georgia,serif", color: T.textFaint, fontSize: 12 }}>{L.noWallPhotosHint}</p>
            : <p style={{ fontFamily: "Georgia,serif", color: T.textFaint, fontSize: 12 }}>{L.signInToAdd}</p>}
          {isAdmin && (
            <button onClick={() => setAddModal(true)} style={{ marginTop: 18, background: "#C8102E", border: "none", borderRadius: "999px", padding: "10px 24px", color: "#fff", fontFamily: "'Oswald',sans-serif", fontSize: 13, fontWeight: 700, letterSpacing: "0.12em", cursor: "pointer", boxShadow: "0 4px 16px #C8102E44" }}>{L.uploadFirst}</button>
          )}
        </div>
      ) : (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(260px,1fr))", gap: 16 }}>
          {photos.map((photo, i) => (
            <div key={photo.id} onClick={() => setViewPhoto(photo)} style={{ borderRadius: 12, overflow: "hidden", border: `2px solid ${T.border}`, cursor: "pointer", animation: `popIn 0.3s ease ${i * 0.06}s both`, transition: "transform 0.2s,box-shadow 0.2s,border-color 0.15s", background: T.bgCard, boxShadow: "0 3px 12px #00000010" }}
              onMouseEnter={e => { e.currentTarget.style.transform = "scale(1.02)"; e.currentTarget.style.borderColor = "#C8102E"; e.currentTarget.style.boxShadow = "0 8px 28px #C8102E22"; }}
              onMouseLeave={e => { e.currentTarget.style.transform = ""; e.currentTarget.style.borderColor = T.border; e.currentTarget.style.boxShadow = "0 3px 12px #00000010"; }}>
              <div style={{ width: "100%", height: 200, overflow: "hidden" }}>
                <img src={photo.image} alt={photo.caption || "Can wall"} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
              </div>
              {(photo.caption || true) && (
                <div style={{ padding: "10px 14px", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <div>
                    {photo.caption && <div style={{ fontFamily: "Georgia,serif", fontStyle: "italic", fontSize: 13, color: T.text, marginBottom: 2 }}>{photo.caption}</div>}
                    <div style={{ fontFamily: "'Oswald',sans-serif", fontSize: 9, color: T.textFaint, letterSpacing: "0.1em" }}>{fmtDate(photo.addedAt)}</div>
                  </div>
                  {isAdmin && (
                    <button onClick={e => { e.stopPropagation(); removePhoto(photo.id); }} style={{ background: "none", border: "none", color: "#C8102E66", fontSize: 18, cursor: "pointer", padding: 4 }}>🗑</button>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Crop modal for wall photos — high quality, but capped well under Vercel's ~4.5MB serverless function body limit to avoid 413s */}
      {/* Crop modal for wall photos — high quality. Uploads go straight to Blob storage
          via a client token (see handleCropped), so we're no longer squeezed by the
          serverless function's ~4.5MB body limit; target a generous ceiling instead. */}
      {cropSrc && <CropModal src={cropSrc} T={T} quality={0.95} targetKB={6000} originalFile={pendingEditFile} onCrop={handleCropped} onCancel={() => { setCropSrc(null); setPendingEditFile(null); URL.revokeObjectURL(cropSrc); }} />}

      {/* Add photo modal */}
      {addModal && (
        <ModalShell onClose={() => { setAddModal(false); setNewImage(null); setNewCaption(""); }} T={T}>
          <div style={{ fontFamily: "'Satisfy',cursive", fontSize: 28, color: "#C8102E", textAlign: "center", marginBottom: 4 }}>{L.addPhotoTitle}</div>
          <div style={{ width: 46, height: 3, background: "#C8102E", margin: "0 auto 18px", borderRadius: 2 }} />
          <div
            onDragOver={e => { e.preventDefault(); setDrag(true); }}
            onDragLeave={() => setDrag(false)}
            onDrop={e => { e.preventDefault(); setDrag(false); handleFile(e.dataTransfer.files[0]); }}
            style={{ border: `2px dashed ${drag ? "#C8102E" : T.border}`, borderRadius: 12, padding: 16, textAlign: "center", cursor: "pointer", marginBottom: 14, background: drag ? "#C8102E08" : T.bgInput, transition: "all 0.2s", minHeight: 140, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 8, position: "relative", overflow: "hidden" }}>
            <input ref={fileRef} type="file" accept="image/*,image/heic,image/heif" style={{ position: "absolute", inset: 0, opacity: 0, cursor: "pointer", width: "100%", height: "100%", zIndex: 2 }} onChange={e => handleFile(e.target.files[0])} />
            {uploading
              ? <><span style={{ fontSize: 36, animation: "spin 1s linear infinite", display: "inline-block" }}>⏳</span><p style={{ color: T.textFaint, fontFamily: "'Oswald',sans-serif", fontSize: 9 }}>{L.loading}</p></>
              : newImage
                ? <img src={newImage} alt="preview" style={{ maxHeight: 200, maxWidth: "100%", borderRadius: 8, objectFit: "contain", position: "relative", zIndex: 1 }} />
                : <><span style={{ fontSize: 40 }}>🖼️</span><p style={{ color: T.textFaint, fontFamily: "'Oswald',sans-serif", fontSize: 9, letterSpacing: "0.12em" }}>{L.tapToUpload}</p></>}
          </div>
          {newImage && !uploading && (
            <button onClick={() => { setNewImage(null); fileRef.current.click(); }} style={{ width: "100%", marginBottom: 10, padding: "6px", background: "transparent", border: `1.5px solid ${T.border}`, borderRadius: 8, color: T.textMuted, fontFamily: "'Oswald',sans-serif", fontSize: 10, letterSpacing: "0.1em", cursor: "pointer" }}>{L.changeRecrop}</button>
          )}
          {uploadErr && <p style={{ color: "#FF6B00", fontFamily: "'Oswald',sans-serif", fontSize: 9, marginBottom: 8 }}>{uploadErr}</p>}
          <label style={{ fontFamily: "'Oswald',sans-serif", fontSize: 9, color: T.textMuted, letterSpacing: "0.15em", display: "block", marginBottom: 5 }}>{L.caption}</label>
          <input value={newCaption} onChange={e => setNewCaption(e.target.value)} placeholder="e.g. My bedroom shelf, Jan 2025"
            style={{ width: "100%", padding: "10px 13px", marginBottom: 16, background: T.bgInput, border: `2px solid ${T.border}`, borderRadius: 9, color: T.text, fontFamily: "Georgia,serif", fontSize: 13 }} />
          <button onClick={addPhoto} disabled={!newImage}
            style={{ width: "100%", padding: "13px", background: newImage ? "#C8102E" : T.border, border: "none", borderRadius: 11, color: newImage ? "#fff" : T.textFaint, fontFamily: "'Oswald',sans-serif", fontSize: 15, fontWeight: 700, letterSpacing: "0.15em", cursor: newImage ? "pointer" : "not-allowed", boxShadow: newImage ? "0 4px 16px #C8102E44" : "none", transition: "all 0.2s" }}>
            {L.addToWall}
          </button>
        </ModalShell>
      )}

      {/* Lightbox */}
      {viewPhoto && (
        <div onClick={() => setViewPhoto(null)} style={{ position: "fixed", inset: 0, zIndex: 300, background: "#000000ee", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", padding: 20, cursor: "zoom-out" }}>
          <img src={viewPhoto.image} alt={viewPhoto.caption || ""} style={{ maxWidth: "95vw", maxHeight: "80vh", objectFit: "contain", borderRadius: 12, boxShadow: "0 0 80px #00000099" }} />
          {viewPhoto.caption && <p style={{ fontFamily: "'Satisfy',cursive", color: "#FFE8D0", fontSize: 22, marginTop: 16, textShadow: "0 2px 8px #000" }}>{viewPhoto.caption}</p>}
          <p style={{ fontFamily: "'Oswald',sans-serif", color: "#ffffff55", fontSize: 10, letterSpacing: "0.2em", marginTop: 8 }}>{L.clickToClose}</p>
        </div>
      )}
    </div>
  );
}

// ─── BLOB MIGRATION TOOL ──────────────────────────────────────────────────────
// Moves images that are at root of Blob (no folder) into collection/ folder
// and updates Supabase with the new URL

function MigrateBlobTool({ T, cans, wishes, wallPhotos, onDone, onSaveCan, onSaveWish, allTags = [] }) {
  const [state, setState] = useState("idle"); // idle | running | done
  const [log, setLog] = useState([]);
  const [count, setCount] = useState({ done: 0, fail: 0, total: 0 });
  const [brokenItems, setBrokenItems] = useState(null); // null = not scanned yet
  const [scanning, setScanning] = useState(false);
  const [reuploadEntry, setReuploadEntry] = useState(null); // { item, type }

  const addLog = (msg) => setLog(p => [...p, msg]);

  const needsFolder = (url) =>
    url && url.startsWith("http") && !url.includes("data:") &&
    !/\/(collection|wishlist|wall)\//.test(url);

  const toMigrate = [
    ...cans.filter(c => needsFolder(c.image)).map(c => ({ item: c, type: "can", folder: "collection", label: c.name })),
    ...wishes.filter(w => needsFolder(w.image)).map(w => ({ item: w, type: "wish", folder: "wishlist", label: w.name })),
    ...(wallPhotos || []).filter(p => needsFolder(p.image)).map(p => ({ item: p, type: "wall", folder: "wall", label: p.caption || p.id })),
  ];

  // Check for items whose image URL returns a 404 (prev migration uploaded but didn't update Supabase)
  const scanBroken = async () => {
    setScanning(true);
    const allItems = [
      ...cans.filter(c => c.image?.startsWith("http")).map(c => ({ item: c, type: "can", label: c.name })),
      ...wishes.filter(w => w.image?.startsWith("http")).map(w => ({ item: w, type: "wish", label: w.name })),
    ];
    const broken = [];
    await Promise.all(allItems.map(async ({ item, type, label }) => {
      try {
        const res = await fetch(item.image, { method: "HEAD", cache: "no-store" });
        if (!res.ok) broken.push({ item, type, label, status: res.status });
      } catch {
        broken.push({ item, type, label, status: "network error" });
      }
    }));
    setBrokenItems(broken);
    setScanning(false);
  };

  // After a re-upload is saved, persist it and drop the record from the broken list
  const handleReuploaded = async (updated) => {
    if (reuploadEntry.type === "wish") await onSaveWish?.(updated);
    else await onSaveCan?.(updated);
    setBrokenItems(bs => (bs || []).filter(b => !(b.type === reuploadEntry.type && b.item.id === reuploadEntry.item.id)));
    setReuploadEntry(null);
  };

  const run = async () => {
    if (toMigrate.length === 0) { addLog("✅ All images already in folders — nothing to migrate!"); return; }
    setState("running");
    setCount({ done: 0, fail: 0, total: toMigrate.length });
    const updatedCans = {}, updatedWishes = {}, updatedWall = {};

    for (const { item, type, folder, label } of toMigrate) {
      try {
        addLog(`⬆️ [${folder}/] ${label}…`);

        // Fetch the image — use no-cors as fallback to handle Blob CDN CORS headers
        let imgBlob;
        try {
          const imgRes = await fetch(item.image);
          if (!imgRes.ok) throw new Error(`HTTP ${imgRes.status}`);
          imgBlob = await imgRes.blob();
        } catch (fetchErr) {
          // Try again via a proxy-style re-fetch with no cache
          const imgRes2 = await fetch(item.image + "?t=" + Date.now());
          if (!imgRes2.ok) throw new Error(`Fetch failed: ${fetchErr.message}`);
          imgBlob = await imgRes2.blob();
        }

        if (!imgBlob || imgBlob.size === 0) throw new Error("Fetched image is empty — file may be inaccessible");

        const upRes = await fetch("/api/upload", {
          method: "POST",
          headers: {
            "Content-Type": imgBlob.type || "image/jpeg",
            "x-filename": `${folder}/${Date.now()}.jpg`,
            "x-canvault-auth": atob(_PH),
          },
          body: imgBlob,
        });

        const upText = await upRes.text();
        if (!upRes.ok) throw new Error(`Upload failed ${upRes.status}: ${upText}`);
        let newUrl;
        try { newUrl = JSON.parse(upText).url; } catch { throw new Error(`Upload response not JSON: ${upText.slice(0, 80)}`); }
        if (!newUrl) throw new Error("Upload returned no URL");

        // Update Supabase with new URL
        if (type === "can") { await db.upsertCan({ ...item, image: newUrl }); updatedCans[item.id] = newUrl; }
        else if (type === "wish") { await db.upsertWish({ ...item, image: newUrl }); updatedWishes[item.id] = newUrl; }
        else if (type === "wall") { await db.updateWallPhoto({ ...item, image: newUrl }); updatedWall[item.id] = newUrl; }

        // Delete old blob
        await deleteFromBlob(item.image);

        addLog(`✅ ${label} → ${folder}/`);
        setCount(c => ({ ...c, done: c.done + 1 }));
      } catch (err) {
        addLog(`❌ Failed: ${label} — ${err.message}`);
        setCount(c => ({ ...c, fail: c.fail + 1 }));
      }
    }

    setState("done");
    onDone({ cans: updatedCans, wishes: updatedWishes, wall: updatedWall });
  };

  // Always render — even if nothing to migrate, the broken checker is useful
  // Group counts by folder for the summary
  const byFolder = toMigrate.reduce((acc, { folder }) => { acc[folder] = (acc[folder] || 0) + 1; return acc; }, {});

  return (
    <div style={{ width: "100%", background: T.bgCard, border: `2px solid ${T.border}`, borderRadius: 12, padding: "16px 20px" }}>
      {reuploadEntry && (
        <AddEditModal
          T={T}
          initial={reuploadEntry.item}
          extraFields={reuploadEntry.type === "wish" ? ["note"] : []}
          folder={reuploadEntry.type === "wish" ? "wishlist" : "collection"}
          allTags={allTags}
          onSave={handleReuploaded}
          onClose={() => setReuploadEntry(null)}
        />
      )}
      <p style={{ fontFamily: "'Oswald',sans-serif", fontSize: 10, color: T.textMuted, letterSpacing: "0.15em", marginBottom: 8 }}>
        🗂️ BLOB FOLDER MIGRATION
      </p>
      {state === "idle" && (
        <>
          {toMigrate.length > 0 ? (
            <>
              <p style={{ fontFamily: "Georgia,serif", fontSize: 12, color: T.text, marginBottom: 8 }}>
                Found <strong>{toMigrate.length}</strong> image{toMigrate.length !== 1 ? "s" : ""} in the Blob root (no folder). This moves them into the correct folders and updates Supabase.
              </p>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
                {Object.entries(byFolder).map(([folder, n]) => (
                  <span key={folder} style={{ padding: "3px 10px", background: T.bgInput, border: `1.5px solid ${T.border}`, borderRadius: "999px", fontFamily: "'Oswald',sans-serif", fontSize: 10, color: T.textMuted, letterSpacing: "0.08em" }}>
                    {folder === "collection" ? "🥤" : folder === "wishlist" ? "⭐" : "📸"} {n} → <code>{folder}/</code>
                  </span>
                ))}
              </div>
              <button onClick={run} style={{ background: "#C8102E", border: "none", borderRadius: 10, padding: "10px 22px", color: "#fff", fontFamily: "'Oswald',sans-serif", fontSize: 12, fontWeight: 700, letterSpacing: "0.12em", cursor: "pointer" }}>
                ▶ MIGRATE {toMigrate.length} IMAGE{toMigrate.length !== 1 ? "S" : ""}
              </button>
            </>
          ) : (
            <p style={{ fontFamily: "Georgia,serif", fontSize: 12, color: "#22C55E", fontStyle: "italic", marginBottom: 10 }}>✅ All images already in folders.</p>
          )}

          {/* Broken image scanner */}
          <div style={{ marginTop: 14, paddingTop: 14, borderTop: `1.5px dashed ${T.border}` }}>
            <p style={{ fontFamily: "'Oswald',sans-serif", fontSize: 9, color: T.textMuted, letterSpacing: "0.15em", marginBottom: 6 }}>🔍 BROKEN IMAGE CHECKER</p>
            <p style={{ fontFamily: "Georgia,serif", fontSize: 11, color: T.textFaint, fontStyle: "italic", marginBottom: 8 }}>
              Checks if any Supabase records point to deleted/missing Blob files (e.g. from a failed migration).
            </p>
            {brokenItems === null && !scanning && (
              <button onClick={scanBroken} style={{ background: T.bgInput, border: `1.5px solid ${T.border}`, borderRadius: 8, padding: "7px 16px", color: T.textMuted, fontFamily: "'Oswald',sans-serif", fontSize: 10, letterSpacing: "0.1em", cursor: "pointer" }}>
                CHECK FOR BROKEN IMAGES
              </button>
            )}
            {scanning && <p style={{ fontFamily: "'Oswald',sans-serif", fontSize: 10, color: T.textMuted }}>⏳ Checking URLs…</p>}
            {brokenItems !== null && !scanning && (
              brokenItems.length === 0
                ? <p style={{ fontFamily: "Georgia,serif", fontSize: 12, color: "#22C55E", fontStyle: "italic" }}>✅ No broken image URLs found!</p>
                : <div>
                    <p style={{ fontFamily: "'Oswald',sans-serif", fontSize: 10, color: "#FF6B00", letterSpacing: "0.1em", marginBottom: 8 }}>
                      ⚠️ {brokenItems.length} RECORD{brokenItems.length !== 1 ? "S" : ""} WITH BROKEN IMAGE URL
                    </p>
                    <div style={{ display: "flex", flexDirection: "column", gap: 4, marginBottom: 8 }}>
                      {brokenItems.map(({ item, type, label, status }) => (
                        <div key={item.id} style={{ display: "flex", alignItems: "center", gap: 8, padding: "6px 10px", background: "#FF6B0011", border: `1.5px solid #FF6B0033`, borderRadius: 7 }}>
                          <span style={{ fontSize: 14 }}>{type === "can" ? "🥤" : "⭐"}</span>
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ fontFamily: "'Playfair Display',serif", fontSize: 12, color: T.text, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{label}</div>
                            <div style={{ fontFamily: "'Oswald',sans-serif", fontSize: 9, color: "#FF6B00", letterSpacing: "0.05em" }}>{status} · {item.image?.split("/").slice(-2).join("/")}</div>
                          </div>
                          <button onClick={() => setReuploadEntry({ item, type })} style={{ flexShrink: 0, background: "#C8102E", border: "none", borderRadius: 7, padding: "6px 12px", color: "#fff", fontFamily: "'Oswald',sans-serif", fontSize: 10, fontWeight: 700, letterSpacing: "0.1em", cursor: "pointer" }}>
                            ⬆ REUPLOAD
                          </button>
                        </div>
                      ))}
                    </div>
                    <p style={{ fontFamily: "Georgia,serif", fontSize: 11, color: T.textFaint, fontStyle: "italic" }}>
                      Tap REUPLOAD on a record to pick a new photo for it.
                    </p>
                  </div>
            )}
          </div>
        </>
      )}
      {(state === "running" || state === "done") && (
        <>
          <div style={{ display: "flex", gap: 16, marginBottom: 10, flexWrap: "wrap" }}>
            {[["✅ Done", count.done, "#22C55E"], ["❌ Failed", count.fail, "#FF4444"], ["Total", count.total, T.textMuted]].map(([l, v, c]) => (
              <div key={l} style={{ textAlign: "center" }}>
                <div style={{ fontFamily: "'Playfair Display',serif", fontSize: 22, fontWeight: 900, color: c }}>{v}</div>
                <div style={{ fontFamily: "'Oswald',sans-serif", fontSize: 9, color: T.textFaint, letterSpacing: "0.1em" }}>{l}</div>
              </div>
            ))}
          </div>
          <div style={{ height: 4, background: T.border, borderRadius: 2, marginBottom: 10, overflow: "hidden" }}>
            <div style={{ height: "100%", background: "#22C55E", borderRadius: 2, width: `${((count.done + count.fail) / Math.max(count.total, 1)) * 100}%`, transition: "width 0.3s" }} />
          </div>
          <div style={{ maxHeight: 160, overflowY: "auto", background: T.bgInput, borderRadius: 8, padding: "8px 10px", fontFamily: "'Oswald',sans-serif", fontSize: 10, color: T.textMuted, letterSpacing: "0.05em", lineHeight: 1.8 }}>
            {log.map((l, i) => <div key={i}>{l}</div>)}
          </div>
          {state === "done" && <p style={{ fontFamily: "Georgia,serif", fontSize: 11, color: "#22C55E", marginTop: 8, fontStyle: "italic" }}>Migration complete! Refresh to see updated images.</p>}
        </>
      )}
    </div>
  );
}

// ─── STATS PAGE ───────────────────────────────────────────────────────────────

function StatsPage({ T, L, isAdmin, canAdvanced = false }) {
  const [cans, setCans] = useState([]);
  const [wishes, setWishes] = useState([]);
  const [wallPhotos, setWallPhotos] = useState([]);
  const [loading, setLoading] = useState(true);
  const [customColors, setCustomColors] = useState(() => loadCustomColors());

  useEffect(() => {
    const loadData = async () => {
      if (!db.isConfigured()) {
        setCans(SAMPLE_CANS); setWishes(SAMPLE_WISHLIST); setWallPhotos([]);
      } else {
        // Load each source independently so one failing (e.g. wall photos
        // not cached yet while offline) can't wipe the real data with samples.
        const [c, w, wp] = await Promise.allSettled([db.getCans(), db.getWishlist(), db.getWallPhotos()]);
        if (c.status === "fulfilled") setCans(c.value.map(db.rowToCan));
        else { console.error("CanVault stats: cans failed —", c.reason); setCans(SAMPLE_CANS); }
        if (w.status === "fulfilled") setWishes(w.value.map(db.rowToWish));
        else { console.error("CanVault stats: wishlist failed —", w.reason); setWishes(SAMPLE_WISHLIST); }
        setWallPhotos(wp.status === "fulfilled" ? wp.value.map(db.rowToPhoto) : []);
      }
      setLoading(false);
      // Non-fatal — keeps the brand breakdown chart's colors in sync with Tag Studio across devices.
      if (db.isConfigured()) db.getTagMeta().then(meta => setCustomColors(meta.colors)).catch(() => {});
    };
    loadData();
  }, []);

  if (loading) return <LoadingSpinner T={T} />;

  const tagCounts = cans.reduce((acc, c) => { c.tags.forEach(t => { acc[t] = (acc[t] || 0) + 1; }); return acc; }, {});
  const topTags = Object.entries(tagCounts).sort((a, b) => b[1] - a[1]).slice(0, 10);
  const brandTags = [...new Set([
    ...Object.keys(BRAND_COLORS).filter(b => b !== "default"),
    ...Object.keys(customColors),
  ])];
  const brandCounts = brandTags.map(b => ({ brand: b, count: cans.filter(c => c.tags.includes(b)).length, color: customColors[b] || BRAND_COLORS[b] || "#C8102E" })).filter(b => b.count > 0).sort((a, b) => b.count - a.count);

  // Growth by month
  const byMonth = {};
  cans.forEach(c => {
    const d = new Date(c.addedAt);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    byMonth[key] = (byMonth[key] || 0) + 1;
  });
  const months = Object.entries(byMonth).sort((a, b) => a[0].localeCompare(b[0])).slice(-12);
  const maxMonth = Math.max(...months.map(m => m[1]), 1);

  const Stat = ({ label, value, sub }) => (
    <div style={{ background: T.bgCard, border: `2px solid ${T.border}`, borderRadius: 12, padding: "16px 20px", textAlign: "center" }}>
      <div style={{ fontFamily: "'Playfair Display',serif", fontSize: 36, fontWeight: 900, color: "#C8102E" }}>{value}</div>
      <div style={{ fontFamily: "'Oswald',sans-serif", fontSize: 10, color: T.textMuted, letterSpacing: "0.15em", marginTop: 4 }}>{label}</div>
      {sub && <div style={{ fontFamily: "Georgia,serif", fontSize: 11, color: T.textFaint, marginTop: 2, fontStyle: "italic" }}>{sub}</div>}
    </div>
  );

  // Export JSON
  const exportJSON = () => {
    const data = { cans, wishlist: wishes, exportedAt: new Date().toISOString(), total: cans.length };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = `canvault-backup-${new Date().toISOString().slice(0,10)}.json`; a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div>
      {/* Top stats */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(140px,1fr))", gap: 12, marginBottom: 24 }}>
        <Stat label="CANS IN VAULT" value={cans.length} />
        <Stat label="ON WISHLIST" value={wishes.length} />
        <Stat label="UNIQUE TAGS" value={Object.keys(tagCounts).length} />
        <Stat label="BRANDS" value={brandCounts.length} />
        <Stat label="NEWEST" value="📅" sub={cans.length ? fmtDateShort(Math.max(...cans.map(c => c.addedAt))) : "—"} />
        <Stat label="OLDEST" value="🗄️" sub={cans.length ? fmtDate(Math.min(...cans.map(c => c.addedAt))) : "—"} />
      </div>

      {/* Growth chart */}
      {months.length > 1 && (
        <div style={{ background: T.bgCard, border: `2px solid ${T.border}`, borderRadius: 12, padding: "16px 20px", marginBottom: 20 }}>
          <p style={{ fontFamily: "'Oswald',sans-serif", fontSize: 10, color: T.textMuted, letterSpacing: "0.2em", marginBottom: 14 }}>CANS ADDED PER MONTH</p>
          <div style={{ display: "flex", alignItems: "flex-end", gap: 6, height: 80 }}>
            {months.map(([month, count]) => (
              <div key={month} style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", gap: 4 }}>
                <div style={{ fontFamily: "'Oswald',sans-serif", fontSize: 9, color: T.textMuted }}>{count}</div>
                <div style={{ width: "100%", background: "#C8102E", borderRadius: "3px 3px 0 0", height: `${(count / maxMonth) * 60}px`, minHeight: 4, transition: "height 0.5s" }} />
                <div style={{ fontFamily: "'Oswald',sans-serif", fontSize: 8, color: T.textFaint, letterSpacing: "0.05em" }}>{month.slice(5)}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16, marginBottom: 20 }}>
        {/* Brand breakdown */}
        {brandCounts.length > 0 && (
          <div style={{ background: T.bgCard, border: `2px solid ${T.border}`, borderRadius: 12, padding: "16px 20px" }}>
            <p style={{ fontFamily: "'Oswald',sans-serif", fontSize: 10, color: T.textMuted, letterSpacing: "0.2em", marginBottom: 12 }}>BRANDS</p>
            {brandCounts.slice(0, 8).map(({ brand, count, color }) => (
              <div key={brand} style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
                <div style={{ width: 8, height: 8, borderRadius: "50%", background: color, flexShrink: 0 }} />
                <div style={{ fontFamily: "'Oswald',sans-serif", fontSize: 11, color: T.text, flex: 1, minWidth: 0, letterSpacing: "0.05em" }}>{brand}</div>
                <div style={{ flex: 2, minWidth: 0, height: 6, background: T.border, borderRadius: 3, overflow: "hidden" }}>
                  <div style={{ height: "100%", background: color, width: `${(count / brandCounts[0].count) * 100}%`, borderRadius: 3 }} />
                </div>
                <div style={{ fontFamily: "'Oswald',sans-serif", fontSize: 10, color: T.textMuted, minWidth: 20, textAlign: "right" }}>{count}</div>
              </div>
            ))}
          </div>
        )}

        {/* Top tags */}
        {topTags.length > 0 && (
          <div style={{ background: T.bgCard, border: `2px solid ${T.border}`, borderRadius: 12, padding: "16px 20px" }}>
            <p style={{ fontFamily: "'Oswald',sans-serif", fontSize: 10, color: T.textMuted, letterSpacing: "0.2em", marginBottom: 12 }}>TOP TAGS</p>
            {topTags.map(([tag, count]) => (
              <div key={tag} style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
                <div style={{ fontFamily: "'Oswald',sans-serif", fontSize: 10, color: "#C8102E", flex: 1, minWidth: 0 }}>#{tag}</div>
                <div style={{ flex: 2, minWidth: 0, height: 6, background: T.border, borderRadius: 3, overflow: "hidden" }}>
                  <div style={{ height: "100%", background: "#C8102E", width: `${(count / topTags[0][1]) * 100}%`, borderRadius: 3 }} />
                </div>
                <div style={{ fontFamily: "'Oswald',sans-serif", fontSize: 10, color: T.textMuted, minWidth: 20, textAlign: "right" }}>{count}</div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* On This Day */}
      {(() => {
        const now = new Date();
        const thisMonth = now.getMonth();
        const thisDay = now.getDate();
        const onThisDay = cans.filter(c => {
          if (c.dateUnknown) return false;
          const d = new Date(c.addedAt);
          return d.getMonth() === thisMonth && d.getDate() === thisDay && d.getFullYear() !== now.getFullYear();
        });
        if (onThisDay.length === 0) return null;
        return (
          <div style={{ background: T.bgCard, border: `2px solid #C8102E44`, borderRadius: 12, padding: "16px 20px", marginBottom: 20 }}>
            <p style={{ fontFamily: "'Oswald',sans-serif", fontSize: 10, color: "#C8102E", letterSpacing: "0.2em", marginBottom: 4 }}>📅 ON THIS DAY</p>
            <p style={{ fontFamily: "Georgia,serif", fontSize: 11, color: T.textMuted, fontStyle: "italic", marginBottom: 12 }}>
              You added {onThisDay.length} can{onThisDay.length !== 1 ? "s" : ""} on {fmtDateShort(now.getTime())} in past years
            </p>
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              {onThisDay.map(c => {
                const color = getCanColor(c.tags, customColors);
                const year = new Date(c.addedAt).getFullYear();
                return (
                  <div key={c.id} style={{ display: "flex", alignItems: "center", gap: 8, background: T.bgInput, border: `1.5px solid ${T.border}`, borderRadius: 9, padding: "7px 10px", minWidth: 0 }}>
                    <div style={{ width: 28, height: 42, flexShrink: 0 }}>
                      {c.image ? <img src={c.image} alt={c.name} style={{ width: "100%", height: "100%", objectFit: "contain", borderRadius: 3 }} /> : <CanSvg color={color} name={c.name} />}
                    </div>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontFamily: "'Playfair Display',serif", fontSize: 12, fontWeight: 700, color: T.text, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", maxWidth: 120 }}>{c.name}</div>
                      <div style={{ fontFamily: "'Oswald',sans-serif", fontSize: 9, color: T.textFaint, letterSpacing: "0.1em" }}>{year} · {now.getFullYear() - year}yr ago</div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        );
      })()}

      {/* Export — admin only */}
      {canAdvanced && <div style={{ paddingTop: 16, borderTop: `2px dashed ${T.border}`, display: "flex", flexDirection: "column", gap: 12, alignItems: "center" }}>
        <button onClick={exportJSON} style={{ background: T.bgCard, border: `2px solid ${T.border}`, borderRadius: 12, padding: "12px 28px", color: T.text, fontFamily: "'Oswald',sans-serif", fontSize: 13, letterSpacing: "0.15em", cursor: "pointer" }}>
          {L.exportBtn}
        </button>
        <p style={{ fontFamily: "Georgia,serif", fontSize: 10, color: T.textFaint, fontStyle: "italic" }}>Downloads a JSON file with your full collection + wishlist</p>

        {isAdmin &&         <button onClick={() => {
          const url = new URL(window.location.href);
          url.searchParams.set("debug", "1");
          window.location.href = url.toString();
        }} style={{ background: T.bgCard, border: `2px solid ${T.border}`, borderRadius: 12, padding: "12px 28px", color: T.text, fontFamily: "'Oswald',sans-serif", fontSize: 13, letterSpacing: "0.15em", cursor: "pointer" }}>
          {L.debugBtn}
        </button>}
        <p style={{ fontFamily: "Georgia,serif", fontSize: 10, color: T.textFaint, fontStyle: "italic" }}>Shows service worker / cache diagnostics overlay</p>

        {isAdmin && (<>
        {/* Migration tool */}
        <MigrateBlobTool T={T} cans={cans} wishes={wishes} wallPhotos={wallPhotos}
          onSaveCan={async (can) => {
            if (db.isConfigured()) await db.upsertCan(can).catch(console.error);
            setCans(p => p.map(c => c.id === can.id ? can : c));
          }}
          onSaveWish={async (w) => {
            if (db.isConfigured()) await db.upsertWish(w).catch(console.error);
            setWishes(p => p.map(x => x.id === w.id ? w : x));
          }}
          onDone={({ cans: uc, wishes: uw }) => {
            if (uc) setCans(p => p.map(c => uc[c.id] ? { ...c, image: uc[c.id] } : c));
            if (uw) setWishes(p => p.map(w => uw[w.id] ? { ...w, image: uw[w.id] } : w));
          }} />
        <OrphanCleanupTool T={T} cans={cans} wishes={wishes} wallPhotos={wallPhotos} />
        <BadCropAuditTool T={T} cans={cans} wishes={wishes}
          onSaveCan={async (can) => {
            if (db.isConfigured()) await db.upsertCan(can).catch(console.error);
            setCans(p => p.map(c => c.id === can.id ? can : c));
          }}
          onSaveWish={async (w) => {
            if (db.isConfigured()) await db.upsertWish(w).catch(console.error);
            setWishes(p => p.map(x => x.id === w.id ? w : x));
          }}
        />
        </>)}
      </div>}
    </div>
  );
}

// ─── ORPHAN BLOB CLEANUP TOOL ─────────────────────────────────────────────────
// Finds Blob images not referenced by any can or wish, and deletes them.

function OrphanCleanupTool({ T, cans, wishes, wallPhotos = [] }) {
  const [state, setState] = useState("idle"); // idle | scanning | confirm | deleting | done
  const [orphans, setOrphans] = useState([]);
  const [selected, setSelected] = useState(new Set());
  const [log, setLog] = useState([]);
  const [count, setCount] = useState({ done: 0, fail: 0, total: 0 });

  const addLog = (msg) => setLog(p => [...p, msg]);

  // Normalize Blob URLs — Vercel sometimes returns public.blob.vercel-storage.com
  // but Supabase stores blob.vercel-storage.com (or vice versa). Normalize both.
  const normalizeUrl = (url) => url?.replace(/^https:\/\/[^/]+\.blob\.vercel-storage\.com/, "BLOB") || "";
  const normalizePathname = (url) => {
    try { return new URL(url).pathname; } catch { return url; }
  };

  // All known URLs referenced in Supabase — indexed both by normalized URL and pathname.
  // Wall photos must be included here too, or every wall/ image gets flagged as an orphan.
  const knownNormalized = new Set([
    ...cans.map(c => c.image).filter(Boolean).map(normalizeUrl),
    ...wishes.map(w => w.image).filter(Boolean).map(normalizeUrl),
    ...wallPhotos.map(p => p.image).filter(Boolean).map(normalizeUrl),
  ]);
  const knownPathnames = new Set([
    ...cans.map(c => c.image).filter(Boolean).map(normalizePathname),
    ...wishes.map(w => w.image).filter(Boolean).map(normalizePathname),
    ...wallPhotos.map(p => p.image).filter(Boolean).map(normalizePathname),
  ]);

  const isKnown = (blobUrl) =>
    knownNormalized.has(normalizeUrl(blobUrl)) ||
    knownPathnames.has(normalizePathname(blobUrl));

  const scan = async () => {
    setState("scanning");
    setLog([]);
    setOrphans([]);
    try {
      addLog("🔍 Fetching Blob file list…");
      const res = await fetch("/api/list-blobs", {
        headers: { "x-canvault-auth": atob(_PH) },
      });
      if (!res.ok) throw new Error(`API returned ${res.status} — make sure api/list-blobs.mjs exists`);
      const { blobs } = await res.json();
      addLog(`📦 Found ${blobs.length} files in Blob storage`);

      const found = blobs.filter(b =>
        b.url && b.url.startsWith("http") &&
        !isKnown(b.url)
      );
      addLog(`🗑️ ${found.length} orphaned file${found.length !== 1 ? "s" : ""} not referenced by any can or wish`);
      setOrphans(found);
      setSelected(new Set(found.map(b => b.url)));
      setState("confirm");
    } catch (err) {
      addLog(`❌ Scan failed: ${err.message}`);
      setState("idle");
    }
  };

  const deleteSelected = async () => {
    const toDelete = orphans.filter(b => selected.has(b.url));
    setState("deleting");
    setCount({ done: 0, fail: 0, total: toDelete.length });
    for (const blob of toDelete) {
      try {
        await deleteFromBlob(blob.url);
        addLog(`✅ Deleted: ${blob.pathname || blob.url.split("/").pop()}`);
        setCount(c => ({ ...c, done: c.done + 1 }));
      } catch (err) {
        addLog(`❌ Failed: ${blob.pathname || blob.url} — ${err.message}`);
        setCount(c => ({ ...c, fail: c.fail + 1 }));
      }
    }
    setState("done");
  };

  const toggleAll = () => setSelected(s => s.size === orphans.length ? new Set() : new Set(orphans.map(b => b.url)));

  return (
    <div style={{ width: "100%", background: T.bgCard, border: `2px solid ${T.border}`, borderRadius: 12, padding: "16px 20px", marginTop: 12 }}>
      <p style={{ fontFamily: "'Oswald',sans-serif", fontSize: 10, color: T.textMuted, letterSpacing: "0.15em", marginBottom: 8 }}>
        🗑️ ORPHAN BLOB CLEANUP
      </p>

      {state === "idle" && (
        <>
          <p style={{ fontFamily: "Georgia,serif", fontSize: 12, color: T.text, marginBottom: 10 }}>
            Scans Blob storage for images not referenced by any can or wishlist item, then lets you delete them to free up space.
          </p>
          <button onClick={scan} style={{ background: "#C8102E", border: "none", borderRadius: 10, padding: "10px 22px", color: "#fff", fontFamily: "'Oswald',sans-serif", fontSize: 12, fontWeight: 700, letterSpacing: "0.12em", cursor: "pointer" }}>
            🔍 SCAN FOR ORPHANS
          </button>
        </>
      )}

      {state === "scanning" && (
        <p style={{ fontFamily: "'Oswald',sans-serif", fontSize: 11, color: T.textMuted, letterSpacing: "0.1em" }}>⏳ Scanning…</p>
      )}

      {state === "confirm" && (
        <>
          {orphans.length === 0 ? (
            <p style={{ fontFamily: "Georgia,serif", fontSize: 13, color: "#22C55E", fontStyle: "italic" }}>✅ No orphaned files found — Blob storage is clean!</p>
          ) : (
            <>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                <p style={{ fontFamily: "'Oswald',sans-serif", fontSize: 10, color: "#C8102E", letterSpacing: "0.1em" }}>
                  {selected.size} OF {orphans.length} SELECTED FOR DELETION
                </p>
                <button onClick={toggleAll} style={{ background: "none", border: "none", color: T.textMuted, fontFamily: "'Oswald',sans-serif", fontSize: 9, cursor: "pointer", textDecoration: "underline", letterSpacing: "0.1em" }}>
                  {selected.size === orphans.length ? "DESELECT ALL" : "SELECT ALL"}
                </button>
              </div>
              <div style={{ maxHeight: "28vh", overflowY: "auto", display: "flex", flexDirection: "column", gap: 5, marginBottom: 12 }}>
                {orphans.map(b => {
                  const filename = b.pathname || b.url.split("/").pop();
                  const isImg = /\.(jpg|jpeg|png|webp|gif)$/i.test(filename);
                  return (
                    <div key={b.url} onClick={() => setSelected(s => { const n = new Set(s); n.has(b.url) ? n.delete(b.url) : n.add(b.url); return n; })}
                      style={{ display: "flex", alignItems: "center", gap: 10, padding: "7px 10px", background: selected.has(b.url) ? "#C8102E0f" : T.bgInput, border: `1.5px solid ${selected.has(b.url) ? "#C8102E44" : T.border}`, borderRadius: 8, cursor: "pointer", transition: "all 0.12s" }}>
                      <div style={{ width: 18, height: 18, borderRadius: 4, border: `2px solid ${selected.has(b.url) ? "#C8102E" : T.border}`, background: selected.has(b.url) ? "#C8102E" : "transparent", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0, fontSize: 11, color: "#fff" }}>
                        {selected.has(b.url) ? "✓" : ""}
                      </div>
                      {isImg && <img src={b.url} alt="" style={{ width: 32, height: 48, objectFit: "contain", borderRadius: 3, flexShrink: 0, opacity: 0.8 }} onError={e => e.target.style.display = "none"} />}
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontFamily: "'Oswald',sans-serif", fontSize: 10, color: T.text, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", letterSpacing: "0.05em" }}>{filename}</div>
                        <div style={{ fontFamily: "Georgia,serif", fontSize: 9, color: T.textFaint, fontStyle: "italic" }}>{b.size ? `${(b.size / 1024).toFixed(0)} KB` : ""}</div>
                      </div>
                    </div>
                  );
                })}
              </div>
              <div style={{ display: "flex", gap: 8 }}>
                <button onClick={() => { setState("idle"); setOrphans([]); setLog([]); }} style={{ flex: 1, padding: "9px", background: T.bgInput, border: `2px solid ${T.border}`, borderRadius: 9, color: T.textMuted, fontFamily: "'Oswald',sans-serif", fontSize: 10, letterSpacing: "0.1em", cursor: "pointer" }}>CANCEL</button>
                <button onClick={deleteSelected} disabled={selected.size === 0}
                  style={{ flex: 2, padding: "9px", background: selected.size > 0 ? "#C8102E" : T.border, border: "none", borderRadius: 9, color: "#fff", fontFamily: "'Oswald',sans-serif", fontSize: 11, fontWeight: 700, letterSpacing: "0.1em", cursor: selected.size > 0 ? "pointer" : "not-allowed" }}>
                  🗑️ DELETE {selected.size} FILE{selected.size !== 1 ? "S" : ""}
                </button>
              </div>
            </>
          )}
        </>
      )}

      {(state === "deleting" || state === "done") && (
        <>
          <div style={{ display: "flex", gap: 16, marginBottom: 10 }}>
            {[["✅ Deleted", count.done, "#22C55E"], ["❌ Failed", count.fail, "#FF4444"], ["Total", count.total, T.textMuted]].map(([l, v, c]) => (
              <div key={l} style={{ textAlign: "center" }}>
                <div style={{ fontFamily: "'Playfair Display',serif", fontSize: 22, fontWeight: 900, color: c }}>{v}</div>
                <div style={{ fontFamily: "'Oswald',sans-serif", fontSize: 9, color: T.textFaint, letterSpacing: "0.1em" }}>{l}</div>
              </div>
            ))}
          </div>
          <div style={{ height: 4, background: T.border, borderRadius: 2, marginBottom: 10, overflow: "hidden" }}>
            <div style={{ height: "100%", background: "#22C55E", borderRadius: 2, width: `${((count.done + count.fail) / Math.max(count.total, 1)) * 100}%`, transition: "width 0.3s" }} />
          </div>
          <div style={{ maxHeight: 140, overflowY: "auto", background: T.bgInput, borderRadius: 8, padding: "8px 10px", fontFamily: "'Oswald',sans-serif", fontSize: 10, color: T.textMuted, letterSpacing: "0.05em", lineHeight: 1.8 }}>
            {log.map((l, i) => <div key={i}>{l}</div>)}
          </div>
          {state === "done" && <p style={{ fontFamily: "Georgia,serif", fontSize: 11, color: "#22C55E", marginTop: 8, fontStyle: "italic" }}>Done! {count.done} file{count.done !== 1 ? "s" : ""} deleted.</p>}
        </>
      )}
    </div>
  );
}

// ─── BAD CROP AUDIT TOOL ────────────────────────────────────────────────────
// Scans every can/wish photo for how much of the frame is near-white pixels
// (#ffffff-ish background) — a high ratio usually means the photo was
// cropped too loosely and should be tightened up.

function BadCropAuditTool({ T, cans, wishes, onSaveCan, onSaveWish }) {
  const [state, setState] = useState("idle"); // idle | scanning | done
  const [threshold, setThreshold] = useState(35); // % white pixels to flag
  const [results, setResults] = useState([]); // [{ item, kind, ratio, bbox }]
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [editEntry, setEditEntry] = useState(null); // { item, kind, ratio } currently being cropped/edited
  const [cropSrc, setCropSrc] = useState(null);
  const [cropErr, setCropErr] = useState("");
  const [savingCrop, setSavingCrop] = useState(false);

  const targets = [
    ...cans.filter(c => c.image).map(c => ({ item: c, kind: "can" })),
    ...wishes.filter(w => w.image).map(w => ({ item: w, kind: "wish" })),
  ];
  const allTags = [...new Set([...cans, ...wishes].flatMap(c => c.tags || []))];

  const scan = async () => {
    setState("scanning");
    setProgress({ done: 0, total: targets.length });
    const found = [];
    let done = 0;
    for (const { item, kind } of targets) {
      try {
        const img = await loadImageCrossOrigin(item.image);
        const info = await computeCropInfo(img);
        if (info != null) found.push({ item, kind, ratio: info.ratio, bbox: info.bbox });
      } catch {
        // unreadable image — the orphan/broken-image tools handle those separately
      }
      done++;
      setProgress({ done, total: targets.length });
    }
    found.sort((a, b) => b.ratio - a.ratio);
    setResults(found);
    setState("done");
  };

  // After a re-crop is saved, drop it from the flagged list — it's been
  // reviewed. A rescan will re-flag it if it's genuinely still too loose.
  const handleSaved = async (updated) => {
    if (editEntry.kind === "wish") await onSaveWish(updated);
    else await onSaveCan(updated);
    setResults(rs => rs.filter(r => !(r.kind === editEntry.kind && r.item.id === editEntry.item.id)));
    closeCrop();
  };

  // Crop the EXISTING photo directly — no file picker. We fetch it as a blob so
  // the canvas isn't CORS-tainted, hand it to CropModal, then upload the result.
  const openCrop = async (entry) => {
    setEditEntry(entry);
    setCropErr("");
    try {
      const res = await fetch(entry.item.image, { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setCropSrc(URL.createObjectURL(await res.blob()));
    } catch (err) {
      setCropErr(`Couldn't load photo (${err.message})`);
    }
  };
  const closeCrop = () => {
    if (cropSrc) URL.revokeObjectURL(cropSrc);
    setCropSrc(null); setEditEntry(null); setSavingCrop(false);
  };
  const handleCropDone = async (croppedFile) => {
    const { item, kind } = editEntry;
    setSavingCrop(true); setCropErr("");
    try {
      const compressed = await compressCanPhoto(croppedFile);
      const cm = await computeAllColorMethods(compressed).catch(() => null);
      const avgColor = cm ? (cm[getActiveColorMethodId()] || item.avgColor) : item.avgColor;
      const res = await fetch("/api/upload", {
        method: "POST",
        headers: {
          "Content-Type": "image/jpeg",
          "x-filename": `${kind === "wish" ? "wishlist" : "collection"}/${Date.now()}.jpg`,
          "x-canvault-auth": atob(_PH),
        },
        body: compressed,
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(`${res.status}: ${err.error || "unknown"}`);
      }
      const { url } = await res.json();
      await handleSaved({ ...item, image: url, avgColor, colorMethods: cm || item.colorMethods || null });
      deleteOldBlobIfReplaced(item.image, url);
    } catch (err) {
      setCropErr(`Save failed — ${err.message}`);
      setSavingCrop(false);
    }
  };

  const flagged = results.filter(r => r.ratio * 100 >= threshold);

  return (
    <div style={{ width: "100%", background: T.bgCard, border: `2px solid ${T.border}`, borderRadius: 12, padding: "16px 20px", marginTop: 12 }}>
      {cropSrc && !savingCrop && (
        <CropModal src={cropSrc} T={T} quality={0.85} targetKB={150} autoDetect={false} onCrop={handleCropDone} onCancel={closeCrop} />
      )}
      {editEntry && (savingCrop || cropErr) && (
        <p style={{ fontFamily: "'Oswald',sans-serif", fontSize: 10, letterSpacing: "0.1em", color: cropErr ? "#FF4444" : T.textMuted, marginBottom: 8 }}>
          {cropErr || "⏳ Saving cropped photo…"}
          {cropErr && <button onClick={closeCrop} style={{ marginLeft: 8, background: "none", border: "none", color: T.textMuted, cursor: "pointer", textDecoration: "underline", fontSize: 10 }}>dismiss</button>}
        </p>
      )}

      <p style={{ fontFamily: "'Oswald',sans-serif", fontSize: 10, color: T.textMuted, letterSpacing: "0.15em", marginBottom: 8 }}>
        ✂️ BAD CROP AUDIT
      </p>

      {state === "idle" && (
        <>
          <p style={{ fontFamily: "Georgia,serif", fontSize: 12, color: T.text, marginBottom: 10 }}>
            Scans every photo for how much of the frame is near-white background — a high percentage usually means it needs a tighter crop. Tap a flagged photo to crop it right there — no re-upload needed.
          </p>
          <button onClick={scan} style={{ background: "#C8102E", border: "none", borderRadius: 10, padding: "10px 22px", color: "#fff", fontFamily: "'Oswald',sans-serif", fontSize: 12, fontWeight: 700, letterSpacing: "0.12em", cursor: "pointer" }}>
            🔍 SCAN PHOTOS
          </button>
        </>
      )}

      {state === "scanning" && (
        <>
          <div style={{ height: 8, borderRadius: 999, background: T.bgInput, overflow: "hidden", marginBottom: 8 }}>
            <div style={{ height: "100%", background: "#C8102E", width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%`, transition: "width 0.2s" }} />
          </div>
          <p style={{ fontFamily: "'Oswald',sans-serif", fontSize: 11, color: T.textMuted, letterSpacing: "0.1em" }}>
            ⏳ {progress.done} / {progress.total}…
          </p>
        </>
      )}

      {state === "done" && (
        <>
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 6, flexWrap: "wrap" }}>
            <label style={{ fontFamily: "'Oswald',sans-serif", fontSize: 11, color: T.textMuted, letterSpacing: "0.05em" }}>
              Flag threshold: {threshold}% white
            </label>
            <input type="range" min="10" max="80" step="5" value={threshold} onChange={e => setThreshold(Number(e.target.value))} style={{ flex: 1, minWidth: 100 }} />
            <button onClick={scan} style={{ background: "none", border: `1.5px solid ${T.border}`, borderRadius: 8, padding: "5px 12px", color: T.textMuted, fontFamily: "'Oswald',sans-serif", fontSize: 10, letterSpacing: "0.08em", cursor: "pointer" }}>
              ↻ RESCAN
            </button>
          </div>

          {flagged.length > 0 && (
            <p style={{ fontFamily: "'Oswald',sans-serif", fontSize: 9, color: T.textFaint, letterSpacing: "0.05em", marginBottom: 10, fontStyle: "italic" }}>
              Tap a photo to re-crop and re-upload it.
            </p>
          )}

          {flagged.length === 0 ? (
            <p style={{ fontFamily: "Georgia,serif", fontSize: 13, color: "#22C55E", fontStyle: "italic" }}>
              ✅ No photos above {threshold}% white — crops look tight!
            </p>
          ) : (
            <>
              <p style={{ fontFamily: "'Oswald',sans-serif", fontSize: 10, color: "#C8102E", letterSpacing: "0.1em", marginBottom: 8 }}>
                {flagged.length} OF {results.length} PHOTOS FLAGGED
              </p>
              <div style={{ maxHeight: "50vh", overflowY: "auto", display: "flex", flexDirection: "column", gap: 8 }}>
                {flagged.map(({ item, kind, ratio }) => (
                  <div key={`${kind}-${item.id}`} onClick={() => openCrop({ item, kind, ratio })}
                    style={{ display: "flex", alignItems: "center", gap: 12, padding: "8px 10px", background: T.bgInput, border: `1.5px solid ${T.border}`, borderRadius: 8, cursor: "pointer" }}>
                    <div style={{
                      position: "relative", width: 64, height: 96, flexShrink: 0, borderRadius: 4, overflow: "hidden",
                      border: "2px solid #000",
                      backgroundColor: "#fafafa",
                      backgroundImage: "linear-gradient(45deg, #ddd 25%, transparent 25%), linear-gradient(-45deg, #ddd 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #ddd 75%), linear-gradient(-45deg, transparent 75%, #ddd 75%)",
                      backgroundSize: "8px 8px",
                      backgroundPosition: "0 0, 0 4px, 4px -4px, -4px 0px",
                    }}>
                      <img src={item.image} alt="" style={{ width: "100%", height: "100%", objectFit: "contain", display: "block" }} onError={e => e.target.style.display = "none"} />
                    </div>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontFamily: "'Playfair Display',serif", fontSize: 12, fontWeight: 700, color: T.text, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                        {item.name}
                      </div>
                      <div style={{ fontFamily: "'Oswald',sans-serif", fontSize: 9, color: T.textFaint, letterSpacing: "0.1em" }}>
                        {kind === "wish" ? "WISHLIST" : "COLLECTION"} · {Math.round(ratio * 100)}% white
                      </div>
                    </div>
                    <div style={{ fontSize: 16, color: T.textFaint, flexShrink: 0 }}>✂️</div>
                  </div>
                ))}
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}

// ─── ROOT APP ─────────────────────────────────────────────────────────────────

// ─── TUTORIAL OVERLAY ─────────────────────────────────────────────────────────
// A quiet, low-friction guided tour: a soft dimmed backdrop with a rounded
// "spotlight" cutout around the real UI element (via a giant box-shadow, no
// masks/SVG needed) and a small tooltip card placed beside it — never on top
// of it. No arrows, no full-bleed illustration. If a step's target isn't in
// the DOM yet (still loading, or an admin-only control for a guest), it
// retries briefly then falls back to a plain centered card so the tour never
// breaks, it just loses its highlight for that one step.
function TutorialOverlay({ steps, onClose, T }) {
  const [stepIdx, setStepIdx] = useState(0);
  const [rect, setRect] = useState(null);
  const step = steps[stepIdx];

  useEffect(() => {
    let cancelled = false;
    let tries = 0;
    if (step.onEnter) step.onEnter();

    const measure = () => {
      if (cancelled) return;
      if (!step.selector) { setRect(null); return; }
      const el = document.querySelector(step.selector);
      if (el) {
        el.scrollIntoView({ block: "center", behavior: "smooth" });
        setTimeout(() => {
          if (cancelled) return;
          setRect(el.getBoundingClientRect());
        }, 260);
      } else if (tries < 5) {
        tries += 1;
        setTimeout(measure, 350);
      } else {
        setRect(null);
      }
    };
    const kickoff = setTimeout(measure, 80);

    const onResize = () => {
      if (!step.selector) return;
      const el = document.querySelector(step.selector);
      if (el) setRect(el.getBoundingClientRect());
    };
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", onResize, true);

    return () => {
      cancelled = true;
      clearTimeout(kickoff);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", onResize, true);
      if (step.onExit) step.onExit();
    };
  }, [stepIdx]);

  const isLast = stepIdx === steps.length - 1;
  const goNext = () => (isLast ? onClose() : setStepIdx(i => i + 1));
  const goPrev = () => setStepIdx(i => Math.max(0, i - 1));

  const pad = 8;
  let tooltipStyle = { position: "fixed", left: "50%", top: "50%", transform: "translate(-50%,-50%)" };
  if (rect) {
    const spaceBelow = window.innerHeight - rect.bottom;
    const spaceAbove = rect.top;
    const below = spaceBelow > 170 || spaceBelow > spaceAbove;
    const top = below ? Math.min(rect.bottom + pad + 10, window.innerHeight - 160) : Math.max(rect.top - pad - 10, 14);
    const left = Math.min(Math.max(rect.left + rect.width / 2, 150), window.innerWidth - 150);
    tooltipStyle = { position: "fixed", left, top, transform: below ? "translate(-50%,0)" : "translate(-50%,-100%)" };
  }

  return createPortal(
    <div style={{ position: "fixed", inset: 0, zIndex: 10000 }}>
      {rect ? (
        <div style={{
          position: "fixed", left: rect.left - pad, top: rect.top - pad,
          width: rect.width + pad * 2, height: rect.height + pad * 2,
          borderRadius: 14, boxShadow: "0 0 0 9999px rgba(20,8,8,0.42)",
          border: "2px solid #C8102Eaa", pointerEvents: "none",
          transition: "left 0.25s ease,top 0.25s ease,width 0.25s ease,height 0.25s ease",
        }} />
      ) : (
        <div style={{ position: "fixed", inset: 0, background: "rgba(20,8,8,0.42)" }} onClick={onClose} />
      )}

      <div style={{ ...tooltipStyle, width: 250, background: T.bgCard, border: `2px solid ${T.border}`, borderRadius: 14, padding: "13px 15px", boxShadow: "0 10px 32px #00000044", fontFamily: "Georgia,serif" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 5 }}>
          <span style={{ fontFamily: "'Oswald',sans-serif", fontSize: 9, letterSpacing: "0.15em", color: T.textFaint }}>{stepIdx + 1} / {steps.length}</span>
          <button onClick={onClose} style={{ background: "none", border: "none", color: T.textFaint, fontSize: 16, cursor: "pointer", lineHeight: 1 }}>×</button>
        </div>
        <div style={{ fontFamily: "'Playfair Display',serif", fontWeight: 700, fontStyle: "italic", color: "#C8102E", fontSize: 15, marginBottom: 4 }}>{step.title}</div>
        <div style={{ fontSize: 12, color: T.text, lineHeight: 1.4, marginBottom: 11 }}>{step.text}</div>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <button onClick={onClose} style={{ background: "none", border: "none", color: T.textFaint, fontFamily: "'Oswald',sans-serif", fontSize: 9, letterSpacing: "0.1em", cursor: "pointer", textDecoration: "underline" }}>SKIP</button>
          <div style={{ display: "flex", gap: 6 }}>
            {stepIdx > 0 && <button onClick={goPrev} style={{ background: "transparent", border: `2px solid ${T.border}`, borderRadius: "999px", padding: "6px 11px", color: T.textMuted, fontFamily: "'Oswald',sans-serif", fontSize: 9, fontWeight: 700, letterSpacing: "0.1em", cursor: "pointer" }}>BACK</button>}
            <button onClick={goNext} style={{ background: "#C8102E", border: "none", borderRadius: "999px", padding: "6px 13px", color: "#fff", fontFamily: "'Oswald',sans-serif", fontSize: 9, fontWeight: 700, letterSpacing: "0.1em", cursor: "pointer" }}>{isLast ? "DONE" : "NEXT"}</button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}

// ─── SHORTCUTS HELP MODAL ─────────────────────────────────────────────────────
function ShortcutsHelpModal({ T, isAdmin, onClose }) {
  const rows = [
    ["/", "Focus search"],
    ["← / →", "Browse to previous / next can (in detail view)"],
    ["1 / 2 / 3 / 4", "Switch view: list / 2-grid / 3-grid / 4-grid"],
    ["R", "Jump to a random can"],
    ["Esc", "Close the open modal"],
    ["?", "Show this help"],
  ];
  const adminRows = [
    ["N", "Add a new can"],
    ["B", "Open bulk upload"],
    ["D", "Scan for duplicates"],
    ["E", "Edit the open can"],
    ["Delete", "Remove the open can"],
  ];
  return (
    <ModalShell onClose={onClose} T={T}>
      <div style={{ fontFamily: "'Satisfy',cursive", fontSize: 28, color: "#C8102E", textAlign: "center", marginBottom: 4 }}>⌨️ Keyboard Shortcuts</div>
      <div style={{ width: 46, height: 3, background: "#C8102E", margin: "0 auto 18px", borderRadius: 2 }} />
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        {[...rows, ...(isAdmin ? adminRows : [])].map(([key, desc]) => (
          <div key={key} style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <span style={{ minWidth: 74, textAlign: "center", padding: "4px 8px", background: T.bgInput, border: `1.5px solid ${T.border}`, borderRadius: 6, fontFamily: "monospace", fontSize: 12, color: "#C8102E", fontWeight: 700 }}>{key}</span>
            <span style={{ fontFamily: "Georgia,serif", fontSize: 12.5, color: T.text }}>{desc}</span>
          </div>
        ))}
      </div>
      <p style={{ textAlign: "center", fontFamily: "'Oswald',sans-serif", fontSize: 9, color: T.textFaint, letterSpacing: "0.08em", marginTop: 16 }}>SHORTCUTS ARE DISABLED WHILE TYPING IN A FIELD</p>
    </ModalShell>
  );
}

export default function App() {
  const [cz, setCz] = useState(false);
  const [isAdmin, setIsAdmin] = useState(() => localStorage.getItem("cv_admin") === "1");
  // Read the share-link token during the first render. Child effects (e.g. the Collection
  // page rewriting its filter params in the URL) run before this component's effects and
  // would otherwise strip ?tester= first.
  const [isTester, setIsTester] = useState(() => {
    if (localStorage.getItem("cv_tester") === "1") return true;
    const token = new URL(window.location.href).searchParams.get("tester");
    if (token !== null && checkTesterToken(token)) { localStorage.setItem("cv_tester", "1"); return true; }
    return false;
  });
  const canAdvanced = isAdmin || isTester; // advanced stats, colour sort switches, voting (no write actions)

  // Share link: the sign-in happens in the useState above; here the token is removed from the address bar.
  useEffect(() => {
    const url = new URL(window.location.href);
    const token = url.searchParams.get("tester");
    if (token === null) return;
    url.searchParams.delete("tester");
    window.history.replaceState(window.history.state, "", url.toString());
  }, []);
  const [showLogin, setShowLogin] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [showTutorial, setShowTutorial] = useState(false);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const navigate = useNavigate();
  const location = useLocation();

  // Global "?" shortcut opens the keyboard-shortcuts help from anywhere in the
  // app. Ignored while typing, and while the tutorial overlay is active.
  useEffect(() => {
    const handler = (e) => {
      if (e.key !== "?") return;
      const tag = document.activeElement?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || document.activeElement?.isContentEditable) return;
      if (showTutorial) return;
      e.preventDefault();
      setShowShortcuts(s => !s);
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [showTutorial]);

  // Auto-launch the tour once, on a visitor's first-ever landing on the Collection
  // page. Delayed slightly so the page has a moment to render before we start
  // measuring elements for the spotlight. Never shows again after the first close
  // (Skip or Done both count), but stays reachable any time via the menu.
  useEffect(() => {
    if (location.pathname !== "/") return;
    if (localStorage.getItem("cv_tutorial_seen")) return;
    const t = setTimeout(() => setShowTutorial(true), 1200);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const closeTutorial = () => {
    setShowTutorial(false);
    setMenuOpen(false);
    localStorage.setItem("cv_tutorial_seen", "1");
  };

  const T = {
    isDark: false,
    bg: "#ffffff",
    bgCard: "#FFFBF5",
    bgInput: "#fff",
    border: "#E8C4A0",
    text: "#2A0A0A",
    textMuted: "#8B4040",
    textFaint: "#C8A080",
    accent: "#C8102E",
    stripe: "#f0ece6",
  };

  // All UI strings — switch between EN and CZ
  const L = cz ? {
    collection: "Sbírka", wishlist: "Přání", canwall: "Stěna", stats: "Statistiky",
    collectionTitle: "Sbírka plechovek", wishlistTitle: "Přání", canwallTitle: "Stěna plechovek", statsTitle: "Statistiky",
    collectionSub: "Kolekce plechovek", tagline: "KAŽDÁ PLECHOVKA MÁ PŘÍBĚH",
    signIn: "🔐 Přihlásit", signOut: "Odhlásit",
    addCan: "+ Přidat", shelfTitle: "JEŠTĚ NEVYPITÉ", bulk: "📦 Hromadně", bulkTags: "🏷️ Hromadně upravit", colors: "🎨 Barvy", recomputeColors: "🎨 Dopočítat barvy",
    random: "🎲 Náhodná", filterTag: "FILTROVAT DLE ŠTÍTKU", filterCountry: "🌍 FILTROVAT DLE ZEMĚ",
    clear: "zrušit", clearFilters: "zrušit filtry", cansInVault: (n) => `${n} PLECHOVEK VE SBÍRCE`,
    showingOf: (n, t) => `ZOBRAZENO ${n} Z ${t}`,
    noCansFound: "Žádné plechovky nenalezeny",
    wishlistSub: "PLECHOVKY, KTERÉ CHCI NAJÍT",
    wishCount: (n) => `${n} POLOŽEK`,
    addWish: "+ Přidat přání", noWishes: "Žádná přání", noWishesFiltered: "Žádná přání v tomto filtru", noWishesHint: "Přidej plechovky, které hledáš!",
    markFound: "✅ Mám ji!", edit: "Upravit", remove: "Odstranit", copy: "📋 Kopírovat", share: "🔗 Sdílet",
    linkCopied: "✅ Odkaz zkopírován!",
    addCanTitle: "Přidat plechovku", editCanTitle: "Upravit",
    saveChanges: "ULOŽIT ZMĚNY", addToVault: "PŘIDAT DO SBÍRKY",
    canName: "NÁZEV PLECHOVKY", tags: "ŠTÍTKY", note: "POZNÁMKA", countries: "ZEMĚ",
    tapToUpload: "Klepni pro nahrání fotky", changeRecrop: "✂️ ZMĚNIT A OŘÍZNOUT",
    addWishTitle: "Přidat přání", canWallSub: "FOTKY POLICE A STĚNY",
    addPhoto: "+ Přidat foto", uploadFirst: "NAHRÁT PRVNÍ FOTO",
    addPhotoTitle: "Přidat foto na stěnu", caption: "POPIS (volitelný)", addToWall: "PŘIDAT NA STĚNU",
    noWallPhotos: "Zatím žádné fotky", noWallPhotosHint: "Nahraj fotku své police nebo výstavky!", signInToAdd: "Přihlas se pro přidání fotek.",
    clickToClose: "KLIKNI KAMKOLIV PRO ZAVŘENÍ",
    signInTitle: "Vítej!", signInSub: "PŘÍSTUP POUZE PRO SBĚRATELE", signInBtn: "PŘIHLÁSIT",
    wrongPw: "Špatné heslo. Zkus znovu.", collectorsOnly: "Jen pro sběratele 🥤",
    loading: "NAČÍTÁNÍ…",
    uploadAll: "⬆️ NAHRÁT", donClose: "✅ HOTOVO — ZAVŘÍT",
    sharedTags: "SDÍLENÉ ŠTÍTKY — přidány ke všem",
    sortLabel: "ŘADIT:", sortNewest: "Nejnovější", sortOldest: "Nejstarší", sortAZ: "A → Z", sortZA: "Z → A", sortBrand: "Značka", sortTag: "Štítek", sortSizeAsc: "Velikost ↑", sortSizeDesc: "Velikost ↓", sortColor: "Barva", sortCountries: "Země",
    searchTags: "hledat štítky…", sizeTags: "VELIKOST", brandTagsLabel: "ZNAČKA", otherTagsLabel: "OSTATNÍ",
    gridView: "⊞ MŘÍŽKA", tileView: "▤ SEZNAM",
    onWishlist: "★ NA MÉM PŘÁNÍ ★", addedOn: "PŘIDÁNO",
    foundItTitle: "NALEZENO", est: "★ ZAL. 2020 ★", every: "★ KAŽDÁ PLECHOVKA SE POČÍTÁ ★",
    exportBtn: "💾 EXPORTOVAT ZÁLOHU JSON",
    debugBtn: "🐛 ZOBRAZIT DEBUG OBRAZOVKU",
  } : {
    collection: "Collection", wishlist: "Wishlist", canwall: "Can Wall", stats: "Stats",
    collectionTitle: "The Collection", wishlistTitle: "Wishlist", canwallTitle: "Can Wall", statsTitle: "Stats",
    collectionSub: "SODA CAN COLLECTION", tagline: "★ EVERY CAN TELLS A STORY ★",
    signIn: "🔐 Sign in", signOut: "Sign out",
    addCan: "+ Add Can", shelfTitle: "NOT EMPTIED YET", bulk: "📦 Bulk", bulkTags: "🏷️ Bulk Edit", colors: "🎨 Colors", recomputeColors: "🎨 Recompute Colors",
    random: "🎲 Random", filterTag: "FILTER BY TAG", filterCountry: "🌍 FILTER BY COUNTRY",
    clear: "clear", clearFilters: "clear filters", cansInVault: (n) => `${n} CANS IN VAULT`,
    showingOf: (n, t) => `SHOWING ${n} OF ${t}`,
    noCansFound: "No cans found",
    wishlistSub: "CANS I WANT TO FIND",
    wishCount: (n) => `${n} ITEMS`,
    addWish: "+ Add Wish", noWishes: "No wishes yet", noWishesFiltered: "No wishes match these filters", noWishesHint: "Add cans you're hunting for!",
    markFound: "✅ Found it!", edit: "Edit", remove: "Remove", copy: "📋 Copy", share: "🔗 Share Can",
    linkCopied: "✅ Link copied!",
    addCanTitle: "Add a Can", editCanTitle: "Edit",
    saveChanges: "SAVE CHANGES", addToVault: "ADD TO VAULT",
    canName: "CAN NAME", tags: "TAGS", note: "NOTE", countries: "COUNTRIES",
    tapToUpload: "TAP TO UPLOAD PHOTO", changeRecrop: "✂️ CHANGE & RE-CROP",
    addWishTitle: "Add a Wish", canWallSub: "SHELF & WALL PHOTOS",
    addPhoto: "+ Add Photo", uploadFirst: "UPLOAD FIRST PHOTO",
    addPhotoTitle: "Add Wall Photo", caption: "CAPTION (optional)", addToWall: "ADD TO WALL",
    noWallPhotos: "No wall photos yet", noWallPhotosHint: "Upload a photo of your collection shelves!", signInToAdd: "Sign in to add photos.",
    clickToClose: "CLICK ANYWHERE TO CLOSE",
    signInTitle: "Welcome!", signInSub: "COLLECTOR ACCESS ONLY", signInBtn: "SIGN IN",
    wrongPw: "Incorrect password. Please try again.", collectorsOnly: "Collectors only 🥤",
    loading: "LOADING…",
    uploadAll: "⬆️ UPLOAD ALL", donClose: "✅ DONE — CLOSE",
    sharedTags: "SHARED TAGS — added to every can",
    sortLabel: "SORT:", sortNewest: "Newest", sortOldest: "Oldest", sortAZ: "A → Z", sortZA: "Z → A", sortBrand: "Brand", sortTag: "Tag", sortSizeAsc: "Size ↑", sortSizeDesc: "Size ↓", sortColor: "Color", sortCountries: "Countries",
    searchTags: "search tags…", sizeTags: "SIZE", brandTagsLabel: "BRAND", otherTagsLabel: "OTHER",
    gridView: "⊞ GRID", tileView: "▤ TILE",
    onWishlist: "★ ON MY WISHLIST ★", addedOn: "ADDED",
    foundItTitle: "FOUND IT", est: "★ EST. 2020 ★", every: "★ EVERY CAN COUNTS ★",
    exportBtn: "💾 EXPORT BACKUP JSON",
    debugBtn: "🐛 OPEN DEBUG SCREEN",
  };

  const NAV = [
    { id: "collection", path: "/", label: L.collection, icon: "🥤", title: L.collectionTitle },
    { id: "wishlist", path: "/wishlist", label: L.wishlist, icon: "⭐", title: L.wishlistTitle },
    { id: "wall", path: "/canwall", label: L.canwall, icon: "📸", title: L.canwallTitle },
    { id: "stats", path: "/stats", label: L.stats, icon: "📊", title: L.statsTitle },
  ];

  const currentNav = NAV.find(n => n.path === location.pathname) || NAV[0];

  const goTo = (path) => {
    navigate(path);
    setMenuOpen(false);
  };

  // Tour steps — each optionally targets a real element via data-tut selector.
  // If a target isn't found (still loading, or admin-only for a guest), the
  // overlay just shows the tip without a spotlight rather than breaking.
  const tutorialSteps = useMemo(() => [
    {
      title: cz ? "Vítej v CanVaultu! 🥤" : "Welcome to CanVault! 🥤",
      text: cz ? "Krátká prohlídka aplikace. Klepni na DALŠÍ, nebo kdykoliv klikni na PŘESKOČIT." : "A quick look around. Tap Next, or Skip any time.",
    },
    {
      selector: '[data-tut="nav-menu"]',
      title: cz ? "Hlavní menu" : "Main menu",
      text: cz ? "Přepínej mezi Sbírkou, Přáními, Stěnou plechovek, Statistikami a přihlášením." : "Switch between Collection, Wishlist, Can Wall, Stats, and sign in from here.",
      onEnter: () => setMenuOpen(true),
      onExit: () => setMenuOpen(false),
    },
    {
      selector: '[data-tut="cz-toggle"]',
      title: cz ? "Jazyk" : "Language",
      text: cz ? "Přepni celou aplikaci mezi angličtinou a češtinou." : "Flip the whole app between English and Czech any time.",
    },
    {
      selector: '[data-tut="search"]',
      title: cz ? "Hledání" : "Search",
      text: cz ? "Hledej podle názvu plechovky nebo štítku." : "Search your collection by can name or tag.",
    },
    {
      selector: '[data-tut="tag-filter"]',
      title: cz ? "Štítky" : "Tag filters",
      text: cz ? "Klepni na štítek pro rychlé zúžení sbírky — třeba dle značky nebo velikosti." : "Tap a tag to narrow the view — by brand, size, or anything you've tagged.",
    },
    {
      selector: '[data-tut="sort-bar"]',
      title: cz ? "Řazení a zobrazení" : "Sort & view",
      text: cz ? "Změň řazení nebo přepni mezi mřížkou a seznamem." : "Change the sort order, or switch between grid and list layouts.",
    },
    {
      selector: '[data-tut="can-card"]',
      title: cz ? "Detail plechovky" : "Can details",
      text: cz ? "Klepnutím na plechovku zobrazíš fotku, štítky a poznámky." : "Tap any can to see its photo, tags, and notes up close.",
    },
  ], [cz]);

  return (
    <div style={{ minHeight: "100vh", background: T.bg, color: T.text, fontFamily: "Georgia,'Times New Roman',serif", transition: "background 0.3s,color 0.3s" }}>
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=Playfair+Display:ital,wght@0,700;0,900;1,400&family=Satisfy&family=Oswald:wght@400;600;700&family=Fjalla+One&display=swap');
        *{box-sizing:border-box;margin:0;padding:0}
        ::-webkit-scrollbar{width:7px}
        ::-webkit-scrollbar-track{background:${T.bg}}
        ::-webkit-scrollbar-thumb{background:#C8102E;border-radius:4px}
        input::placeholder{color:${T.textFaint};font-family:Georgia,serif}
        input:focus{outline:none;border-color:#C8102E!important;box-shadow:0 0 0 3px #C8102E1a}
        @keyframes popIn{from{opacity:0;transform:scale(0.84) translateY(14px)}to{opacity:1;transform:none}}
        @keyframes slideDown{from{opacity:0;transform:translateY(-18px)}to{opacity:1;transform:none}}
        @keyframes slideIn{from{opacity:0;transform:translateY(-8px)}to{opacity:1;transform:none}}
        .hdr{animation:slideDown 0.4s ease}
        button:active{opacity:0.85}
        .mob-menu{animation:slideIn 0.2s ease}
        @keyframes spin{to{transform:rotate(360deg)}}
      `}</style>

      {/* HEADER */}
      <header className="hdr" style={{ background: "#C8102E", borderBottom: "3px solid #8a0000", position: "sticky", top: 0, zIndex: 100, boxShadow: "0 4px 24px #00000055" }}>
        <div style={{ background: "#8a0000", padding: "3px 12px", display: "flex", justifyContent: "center", gap: 16, overflow: "hidden" }}>
          {[L.est, L.every].map(t => (
            <span key={t} style={{ color: "#FFE8D0", fontFamily: "'Oswald',sans-serif", fontSize: 9, letterSpacing: "0.2em", whiteSpace: "nowrap" }}>{t}</span>
          ))}
        </div>

        <div style={{ padding: "10px 16px", display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <button onClick={() => navigate("/")} style={{ display: "flex", alignItems: "center", gap: 8, background: "transparent", border: "none", cursor: "pointer", padding: 0 }}>
            <div style={{ width: 38, height: 38, background: "#FFF5E6", borderRadius: "50%", display: "flex", alignItems: "center", justifyContent: "center", border: "3px solid #FFE8D0" }}>
              <img src="/can.svg" alt="CanVault" style={{ width: 22, height: 22 }} />
            </div>
            <div>
              <div style={{ fontFamily: "'Satisfy',cursive", fontSize: 26, color: "#FFF5E6", lineHeight: 1 }}>CanVault</div>
              <div style={{ fontFamily: "'Oswald',sans-serif", fontSize: 7, color: "#FFD0C0", letterSpacing: "0.2em" }}>{L.collectionSub}</div>
            </div>
          </button>

          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            {/* Czech mode toggle */}
            <button data-tut="cz-toggle" onClick={() => setCz(c => !c)} style={{ background: cz ? "#FFF5E6" : "#8a0000", border: `2px solid ${cz ? "#FFE8D0" : "#5a0000"}`, borderRadius: "999px", padding: "5px 10px", color: cz ? "#C8102E" : "#FFF5E6", fontSize: 11, fontWeight: 700, cursor: "pointer", fontFamily: "'Oswald',sans-serif", letterSpacing: "0.05em", lineHeight: 1 }}>
              🇨🇿
            </button>
            <button data-tut="nav-menu" onClick={() => setMenuOpen(m => !m)} style={{ background: menuOpen ? "#FFF5E6" : "#8a0000", border: `2px solid ${menuOpen ? "#FFE8D0" : "#5a0000"}`, borderRadius: 10, padding: "7px 12px", color: menuOpen ? "#C8102E" : "#FFF5E6", cursor: "pointer", fontSize: 18, lineHeight: 1, fontWeight: 700 }}>
              {menuOpen ? "✕" : "☰"}
            </button>
          </div>
        </div>

        {menuOpen && (
          <div className="mob-menu" style={{ background: "#a00020", borderTop: "2px solid #7a0000", padding: "10px 14px 16px" }}>
            {NAV.map(n => (
              <button key={n.path} onClick={() => goTo(n.path)} style={{ display: "flex", alignItems: "center", gap: 14, width: "100%", padding: "13px 16px", marginBottom: 6, background: currentNav.path === n.path ? "#FFF5E6" : "transparent", border: `2px solid ${currentNav.path === n.path ? "#FFF5E6" : "#FFD0C033"}`, borderRadius: 11, color: currentNav.path === n.path ? "#C8102E" : "#FFE8D0", fontFamily: "'Oswald',sans-serif", fontSize: 15, fontWeight: 700, letterSpacing: "0.1em", cursor: "pointer" }}>
                <span style={{ fontSize: 22 }}>{n.icon}</span>
                <span>{n.label}</span>
                {currentNav.path === n.path && <span style={{ marginLeft: "auto" }}>●</span>}
              </button>
            ))}
            <button onClick={() => { setMenuOpen(false); setTimeout(() => setShowTutorial(true), 150); }} style={{ display: "inline-flex", alignItems: "center", gap: 6, padding: "5px 11px", marginBottom: 6, background: "transparent", border: "1px solid #FFD0C033", borderRadius: 999, color: "#FFD0C0", fontFamily: "'Oswald',sans-serif", fontSize: 10, fontWeight: 700, letterSpacing: "0.08em", cursor: "pointer", opacity: 0.85 }}>
              <span style={{ fontSize: 12 }}>❓</span>
              <span>{cz ? "JAK NA TO" : "HOW IT WORKS"}</span>
            </button>
            <button onClick={() => { setMenuOpen(false); setTimeout(() => setShowShortcuts(true), 150); }} style={{ display: "inline-flex", alignItems: "center", gap: 6, padding: "5px 11px", marginBottom: 6, marginLeft: 6, background: "transparent", border: "1px solid #FFD0C033", borderRadius: 999, color: "#FFD0C0", fontFamily: "'Oswald',sans-serif", fontSize: 10, fontWeight: 700, letterSpacing: "0.08em", cursor: "pointer", opacity: 0.85 }}>
              <span style={{ fontSize: 12 }}>⌨️</span>
              <span>{cz ? "ZKRATKY" : "SHORTCUTS"}</span>
            </button>
            <div style={{ borderTop: "1px solid #FFD0C022", marginTop: 8, paddingTop: 4 }}>
              <OfflineSettings cz={cz} />
            </div>
            <div style={{ borderTop: "1px solid #FFD0C022", marginTop: 4, paddingTop: 12 }}>
              <p style={{ fontFamily: "'Oswald',sans-serif", fontSize: 11, color: "#FFD0C0", letterSpacing: "0.08em", margin: "0 0 10px", opacity: 0.9 }}>
                {cz ? "PŘIHLÁŠEN JAKO: " : "SIGNED IN AS: "}
                <b style={{ color: "#FFF5E6" }}>{isAdmin ? (cz ? "VÝVOJÁŘ" : "DEV") : isTester ? (cz ? "TESTER" : "TESTER") : (cz ? "HOST" : "GUEST")}</b>
              </p>
              {canAdvanced
                ? <button onClick={() => { setIsAdmin(false); setIsTester(false); localStorage.removeItem("cv_admin"); localStorage.removeItem("cv_tester"); setMenuOpen(false); }} style={{ width: "100%", padding: "12px", background: "transparent", border: "2px solid #FFD0C055", borderRadius: 11, color: "#FFD0C0", fontFamily: "'Oswald',sans-serif", fontSize: 13, fontWeight: 700, cursor: "pointer", letterSpacing: "0.1em" }}>{L.signOut.toUpperCase()}</button>
                : <button onClick={() => { setShowLogin(true); setMenuOpen(false); }} style={{ width: "100%", padding: "12px", background: "#FFF5E6", border: "2px solid #FFE8D0", borderRadius: 11, color: "#C8102E", fontFamily: "'Oswald',sans-serif", fontSize: 14, fontWeight: 700, cursor: "pointer", letterSpacing: "0.1em" }}>{L.signIn}</button>
              }
            </div>
          </div>
        )}
      </header>

      {/* HERO BAND */}
      <div style={{ background: "#f0ece6", borderBottom: `3px solid ${T.border}`, padding: "14px 20px" }}>
        <div style={{ maxWidth: 1100, margin: "0 auto", display: "flex", alignItems: "center", gap: 10 }}>
          <span style={{ fontFamily: "'Oswald',sans-serif", fontSize: 10, color: T.textFaint, letterSpacing: "0.15em", cursor: "pointer" }} onClick={() => goTo("/")}>CANVAULT</span>
          {location.pathname !== "/" && <>
            <span style={{ color: T.textFaint, fontSize: 12 }}>›</span>
            <span style={{ fontFamily: "'Oswald',sans-serif", fontSize: 10, color: T.textMuted, letterSpacing: "0.15em" }}>{currentNav?.label.toUpperCase()}</span>
          </>}
        </div>
        <div style={{ maxWidth: 1100, margin: "4px auto 0" }}>
          <h1 style={{ fontFamily: "'Playfair Display',serif", fontSize: "clamp(22px,4vw,38px)", color: "#C8102E", fontWeight: 900, textShadow: "none", lineHeight: 1.1 }}>
            <span style={{ fontStyle: "normal" }}>{currentNav?.icon}</span> <span style={{ fontStyle: "italic" }}>{currentNav?.title}</span>
          </h1>
        </div>
      </div>

      {/* PAGE CONTENT — Collection & Wishlist get the full viewport width so wide grid
          modes (e.g. 5-per-row) can actually fill the screen with more columns on large
          monitors, instead of being capped at the same 1100px reading width as Stats/Wall. */}
      <main style={{ maxWidth: (location.pathname === "/" || location.pathname === "/wishlist") ? "none" : 1100, margin: "0 auto", padding: "20px 14px" }}>
        <Routes>
          <Route path="/" element={<CollectionPage T={T} L={L} isAdmin={isAdmin} canAdvanced={canAdvanced} />} />
          <Route path="/wishlist" element={<WishlistPage T={T} L={L} isAdmin={isAdmin} />} />
          <Route path="/canwall" element={<CanWallPage T={T} L={L} isAdmin={isAdmin} />} />
          <Route path="/stats" element={<StatsPage T={T} L={L} isAdmin={isAdmin} canAdvanced={canAdvanced} />} />
          <Route path="*" element={<CollectionPage T={T} L={L} isAdmin={isAdmin} canAdvanced={canAdvanced} />} />
        </Routes>
      </main>

      {/* Footer */}
      <div style={{ textAlign: "center", padding: "24px 20px", borderTop: `2px dashed ${T.border}`, marginTop: 20 }}>
        <p style={{ fontFamily: "'Satisfy',cursive", fontSize: 22, color: "#C8102E" }}>CanVault</p>
        <p style={{ fontFamily: "'Oswald',sans-serif", fontSize: 8, color: T.textFaint, letterSpacing: "0.2em", marginTop: 4 }}>{L.tagline}</p>
        <p style={{ fontFamily: "'Oswald',sans-serif", fontSize: 8, color: T.textFaint, letterSpacing: "0.15em", marginTop: 4 }}>v{APP_VERSION}</p>
      </div>

      {showLogin && <LoginModal T={T} L={L} onLogin={role => { if (role === "admin") { setIsAdmin(true); localStorage.setItem("cv_admin", "1"); } else { setIsTester(true); localStorage.setItem("cv_tester", "1"); } setShowLogin(false); }} onClose={() => setShowLogin(false)} />}
      {showTutorial && <TutorialOverlay steps={tutorialSteps} onClose={closeTutorial} T={T} />}
      {showShortcuts && <ShortcutsHelpModal T={T} isAdmin={isAdmin} onClose={() => setShowShortcuts(false)} />}
      <OfflineBadge cz={cz} />
    </div>
  );
}
