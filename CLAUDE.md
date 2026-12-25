# CanVault — Claude Context File
Last updated: June 20, 2026 (dd/mm/yyyy dates, tag autocomplete, Supabase-synced tag colors/roles, collapsible Other tags)

Live: canvault.vercel.app | Repo: github.com/tondatonc/canvoult

---

## Credentials & Access

| Service | Value |
|---|---|
| GitHub token | stored in Claude project memory (not committed) |
| Supabase URL | https://nvqckeaulnmkmbllubck.supabase.co |
| Supabase service role key | stored in Vercel env vars only (SUPABASE_SERVICE_ROLE_KEY), never committed |

**Note:** Claude's bash sandbox cannot reach `supabase.co` directly (not in egress allowlist). Supabase access must go through the app's existing Vercel API endpoints, or via the Supabase SQL editor in the dashboard. GitHub API (`api.github.com`) works fine from bash.

---

## Tech Stack

| Layer | Tech |
|---|---|
| Frontend | React 18 + Vite, React Router v6 |
| Database | Supabase (PostgreSQL via REST) |
| Image storage | Vercel Blob |
| Hosting | Vercel (auto-deploys on GitHub push) |

---

## File Structure

```
src/
  App.jsx       — entire frontend (~2850 lines), all components and pages
  db.js         — Supabase database layer
  countries.js  — world country list, resolveCountry(), flagUrl(), COUNTRY_LIST
  main.jsx      — entry point
api/
  upload.mjs    — Vercel serverless: receives image → uploads to Blob
  delete.mjs    — Vercel serverless: deletes image from Blob
  list-blobs.mjs — Vercel serverless: lists all Blob files (for orphan cleanup)
public/
  can.svg       — favicon
index.html
vercel.json     — rewrites all routes to index.html (critical for React Router)
CLAUDE.md       — this file
```

---

## Pages & Routes

| URL | Component | Description |
|---|---|---|
| `/` | CollectionPage | Main can grid/list, search, tag + country filters |
| `/wishlist` | WishlistPage | Cans to find |
| `/canwall` | CanWallPage | Photo gallery of shelves |
| `/stats` | StatsPage | Growth chart, migration tools, export |
| `/?can=ID` | CollectionPage | Deep link — auto-opens specific can detail modal |

---

## Supabase Tables

```sql
cans (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  image_url TEXT,
  tags TEXT[] DEFAULT '{}',
  note TEXT,
  price TEXT,
  countries TEXT[] DEFAULT '{}',
  added_at TIMESTAMPTZ DEFAULT NOW(),
  date_unknown BOOLEAN DEFAULT false
)

wishlist (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  image_url TEXT,
  tags TEXT[] DEFAULT '{}',
  note TEXT,
  price TEXT,
  countries TEXT[] DEFAULT '{}',
  added_at TIMESTAMPTZ DEFAULT NOW()
)

wall_photos (
  id TEXT PRIMARY KEY,
  image_url TEXT NOT NULL,
  caption TEXT,
  added_at TIMESTAMPTZ DEFAULT NOW()
)

pinned (
  can_id TEXT NOT NULL,
  type   TEXT NOT NULL DEFAULT 'can',  -- 'can' | 'wish'
  PRIMARY KEY (can_id, type)
)

tag_meta (
  id     TEXT PRIMARY KEY,   -- single row, id = 'global'
  colors JSONB DEFAULT '{}', -- {tag: hexColor} — same shape as old cv_tag_colors localStorage blob
  roles  JSONB DEFAULT '{}'  -- {tag: "size"} — same shape as old cv_tag_roles localStorage blob
)
```

---

## Environment Variables (Vercel dashboard)

| Variable | Notes |
|---|---|
| `VITE_SUPABASE_URL` | No trailing slash, no /rest/v1/ |
| `VITE_SUPABASE_ANON_KEY` | Supabase anon key |
| `BLOB_READ_WRITE_TOKEN` | Auto-added via Vercel Storage tab |
| `CANVAULT_PASSWORD` | Plain text admin password |

---

## Authentication

- Password stored as base64 in App.jsx: `const _PH = "..."`
- `checkPw(pw)` decodes with `atob(_PH)` and compares
- Admin state persisted to `localStorage` key `cv_admin` = "1"
- Upload/delete/list-blobs APIs check `x-canvault-auth` header vs `CANVAULT_PASSWORD` env var
- Sign-in persists across refreshes; sign-out clears localStorage

---

## Blob Storage Structure

```
collection/timestamp.jpg   — can photos
wishlist/timestamp.jpg     — wishlist photos
wall/timestamp.jpg         — wall/shelf photos
```

**Critical Blob URL gotcha:** Vercel Blob listing API returns URLs with `public.blob.vercel-storage.com` but Supabase may store `blob.vercel-storage.com` (no `public.` prefix). These are the same file. All URL matching must normalize by stripping the full hostname and comparing pathnames only.

**Blob renames files on upload** — the filename sent in `x-filename` gets a random suffix appended by Vercel (e.g. `collection/123.jpg` → `collection/123-AbCdEfGh.jpg`). This means you cannot reconstruct the Blob URL from the original filename.

**Migration history:** Early wishlist/can uploads went to Blob root (no folder). A migration tool in Stats moves them to the correct folders. A failed migration run left some wishlist items with Supabase URLs pointing to deleted root files — those show as "broken" in the broken image checker. Fix: re-upload photo on the wishlist item.

---

## Key Components in App.jsx

| Component | Purpose |
|---|---|
| `CanSvg` | SVG placeholder can, colored by brand tag |
| `FlagImg` | `<img>` from flagcdn.com (Windows-safe, no emoji) |
| `CountryInput` | Multi-country autocomplete |
| `TagPill` | Tag badge with optional count + remove |
| `SortBar` | Sort buttons + Grid/Tile switcher, uses L prop for i18n |
| `CropModal` | Crop with ratio presets, live KB indicator, magnifier |
| `BulkUploadModal` | Multi-photo upload with per-item crop |
| `BulkTagModal` | Select cans → add/remove tags in bulk |
| `TagColorModal` | Assign hex colors to tags |
| `DetailModal` | Can detail: image, tags, countries, share, duplicate, edit, delete |
| `WishDetailModal` | Wishlist detail: two-step "Found it!" with optional image replace |
| `AddEditModal` | Add/edit form: tag autocomplete, date picker, date-unknown checkbox |
| `MigrateBlobTool` | Moves root-level Blob images to correct folders; broken image checker |
| `OrphanCleanupTool` | Lists + deletes Blob files not referenced by any Supabase record |

---

## i18n (Czech/English)

Czech toggle (🇨🇿 button). `const [cz, setCz] = useState(false)` in root App.
`L` object passed as prop to ALL page/modal components — covers all UI strings.
Add both EN and CZ for every new string. Pattern: `L.keyName`.
`SortBar` uses `L.sortLabel`, `L.sortNewest`, `L.sortOldest`, `L.sortAZ`, `L.sortZA`, `L.gridView`, `L.tileView`.

---

## URL State (Filter Sync)

Both CollectionPage (`/`) and WishlistPage (`/wishlist`) sync filters to URL:
- `?q=` — search query
- `?tag=` — comma-separated active tags
- `?sort=` — newest/oldest/az/za (default: newest)
- `?view=` — grid/tile (default: grid)
- `?country=` — active country filter
- `?can=ID` — deep link (CollectionPage only), opens detail modal

`skipUrlSync` ref prevents the URL sync effect from conflicting with deep-link handling on initial load.

---

## Date System

Cans have `addedAt` (timestamp) and `dateUnknown` (boolean).
- `dateUnknown: true` → date stored in DB but never shown in UI; shows "📅 DATE UNKNOWN" instead
- AddEditModal has date picker (YYYY-MM-DD input) + "date unknown" checkbox
- "On This Day" in Stats skips dateUnknown cans

---

## Stats Page Tools

1. **🗂️ Blob Folder Migration** — detects images in Blob root (no folder), moves to `collection/`, `wishlist/`, or `wall/`. Also has **broken image checker** that HEAD-requests all Supabase image URLs in parallel and lists 404s.
2. **🗑️ Orphan Blob Cleanup** — lists all Blob files, cross-references against all Supabase image URLs (normalized to handle `public.blob` vs `blob` hostname difference), lets you delete unmatched files.

---

## Known Gotchas

- `vercel.json` MUST have `/(.*) → /index.html` rewrite
- `VITE_SUPABASE_URL` must NOT end with `/rest/v1/`
- Windows doesn't render flag emoji — always use `<FlagImg>`, never emoji flags
- Supabase May 2026: new tables need explicit GRANTs after creation
- `on_conflict` must go in `Prefer` header, not URL params
- Blob URL mismatch: listing API uses `public.blob.vercel-storage.com`, stored URLs may use `blob.vercel-storage.com` — normalize before comparing
- Blob renames uploaded files with random suffix — cannot match by filename
- `saveCan` has `closeModal`/`refetch` options — bulk upload uses `{ closeModal: false, refetch: false }`
- `skipUrlSync` ref needed to prevent URL sync conflicting with `?can=ID` deep links

---

## Useful SQL

```sql
-- Add missing columns
ALTER TABLE cans ADD COLUMN IF NOT EXISTS note TEXT;
ALTER TABLE cans ADD COLUMN IF NOT EXISTS price TEXT;
ALTER TABLE cans ADD COLUMN IF NOT EXISTS countries TEXT[] DEFAULT '{}';
ALTER TABLE cans ADD COLUMN IF NOT EXISTS date_unknown BOOLEAN DEFAULT false;
ALTER TABLE wishlist ADD COLUMN IF NOT EXISTS price TEXT;
ALTER TABLE wishlist ADD COLUMN IF NOT EXISTS countries TEXT[] DEFAULT '{}';

-- Grants (run after any new table)
GRANT SELECT, INSERT, UPDATE, DELETE ON public.cans TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.wishlist TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.wall_photos TO anon, authenticated;

-- Migrate single country → array
UPDATE cans SET countries = ARRAY[country] WHERE country IS NOT NULL AND country != '' AND (countries IS NULL OR countries = '{}');
UPDATE wishlist SET countries = ARRAY[country] WHERE country IS NOT NULL AND country != '' AND (countries IS NULL OR countries = '{}');

-- tag_meta table (June 20, 2026) — MUST be run manually in Supabase SQL editor.
-- Without this table, tag colors/size-roles fall back to localStorage-only behavior
-- (works on the device that set them, but signed-out visitors on other devices won't
-- see Brand/Size tag sections — this was the root cause of the "size tags missing on
-- signed-out mobile" bug). The app fetches this non-fatally, same .catch(()=>{}) pattern
-- as `pinned`, so nothing breaks if the table doesn't exist yet — it just won't sync.
CREATE TABLE IF NOT EXISTS tag_meta (
  id     TEXT PRIMARY KEY,
  colors JSONB DEFAULT '{}',
  roles  JSONB DEFAULT '{}'
);
ALTER TABLE tag_meta ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE tablename = 'tag_meta' AND policyname = 'allow_all'
  ) THEN
    CREATE POLICY "allow_all" ON tag_meta FOR ALL USING (true) WITH CHECK (true);
  END IF;
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.tag_meta TO anon, authenticated;
```

---

## Claude's Workflow

- Download source via GitHub API, edit locally, parse-check JSX with @babel/parser, push back via GitHub API
- Vercel auto-deploys ~45s after push
- Always update this CLAUDE.md when adding features or discovering gotchas
- GitHub token in project instructions


## Crop Modal — Known Issues & Fixes (June 2026)

- **Transparent PNG black background**: Canvas toBlob with image/jpeg flattens alpha to black. Fix: fill white before drawImage in both doCrop and compressCanPhoto.
- **Default crop box auto-trimming**: Was x:0.1, y:0.1, w:0.8, h:0.8 (cropped 10% off each edge). Fixed to x:0, y:0, w:1, h:1 (full image selected by default).
- **Tall image overflow in crop modal**: No height limit on crop area. Fixed with maxHeight:55vh on crop-area div and img element.

## Auto-crop transparent PNGs (June 2026)

When the crop modal loads a PNG with transparency, it scans pixel alpha values via an offscreen canvas and automatically sets the crop box to the tightest bounding box of non-transparent pixels (alpha >= 10), with 2px padding. Falls back to full image if no transparency is detected or if canvas throws (cross-origin etc). Logic is in the img onLoad handler inside CropModal.

## Bulk Upload — Country + Date fields (June 2026)

Added shared country and date controls to BulkUploadModal:
- SHARED section now has: Tags, Country (multi, type + Enter/+), Date (date picker or "Unknown Date" checkbox)
- Queue items initialised with countries/dateUnknown/date from shared state
- onSave passes countries, dateUnknown, addedAt correctly to saveCan
- Changing shared controls after files are picked propagates to all non-done items

## Transparent PNG auto-crop — all modals (June 2026)

originalFile prop now passed to CropModal from all call sites:
- AddModal: pendingFile
- FoundItModal: pendingFoundFile
- EditModal/WallPhoto: pendingEditFile
- BulkUpload: queue[cropIdx].file
CropModal uses originalFile (if PNG) to scan raw alpha before JPEG conversion.

## Bulk Upload — Tag & Country Autocomplete (June 2026)

- BulkUploadModal now accepts allTags prop (passed from call site)
- Shared tag input has dropdown autocomplete (same style as AddEditModal) — filters allTags, ArrowDown selects first, Escape closes
- Shared country input replaced with the existing CountryInput component — full flag + name autocomplete from COUNTRY_LIST
- CountryInput onChange diff logic: detects added/removed country and propagates to all non-done queue items


## Recently Implemented Features (June 2026)

### Bulk Upload Improvements
- **Auto-crop**: When photos are selected for bulk upload, the crop modal automatically opens for each photo sequentially. After cropping one, the next opens automatically. Manual crop button (✂️) still available if needed.
- **Per-item date editors**: Each can in the bulk upload queue has its own date/unknown-date control inline. "APPLY TO ALL" button copies a per-item date to all remaining cans.

### Bulk Edit Modal (was "Bulk Tags", now "Bulk Edit")
- **Countries bulk add**: New 🌍 COUNTRIES TO ADD section using CountryInput — adds selected countries to all selected cans.
- **Tag filter for can list**: 🔍 FILTER LIST BY TAG section — tap tags to narrow the visible can list. "SELECT VISIBLE" selects only filtered cans. Useful for bulk-editing a subset (e.g., all cans tagged "330ml").
- `onSave` now includes updated `countries` field.

### BulkTagModal signature
```jsx
<BulkTagModal T={T} cans={cans} onSave={async (updatedCans) => { ... }} onClose={() => setModal(null)} />
```


## Session: June 2026 — UI Polish + Bulk Features

### UI Changes (applied to App.jsx)
- **Dark mode removed**: `dark` state and `setDark` deleted. `T` object is now always light (`isDark: false`, bg `#ffffff`).
- **White background**: `T.bg` is `#ffffff` (was warm cream `#FFF5E6`).
- **No glow**: `textShadow` removed from h1 title and header logo.
- **No email**: `tondatonc@gmail.com` footer link removed.
- **Logo → Home button**: The `🥤 CanVault` header logo is now a `<button onClick={() => navigate("/")} ...>` that navigates to the main collection page.
- **Bigger can cards**: Collection and wishlist grids use `minmax(190px,1fr)` (was 155px).
- **Admin-only export/quirk tools**: `StatsPage` now accepts `isAdmin` prop. Export JSON, MigrateBlobTool, OrphanCleanupTool are wrapped in `{isAdmin && ...}`.

### Bulk Upload Improvements
- **Auto-crop**: On `handleFiles`, all item indices are pushed to `autoCropQueue`. A `useEffect` watches `[cropIdx, autoCropQueue]` and auto-opens the crop modal for the next item after each crop is confirmed.
- **Per-item date editors**: Each queue item has inline date/unknown controls stored in `perItemDates` state `{idx: {date, dateUnknown}}`. "APPLY TO ALL" button copies a date to `sharedDate` and all non-done items. Upload uses per-item date with fallback to item/shared date.

### Bulk Edit Modal (was "Bulk Tags")
- Title changed to "Bulk Edit", button label updated.
- **🌍 Countries to add**: `applyCountries` state + `CountryInput` component. Countries are merged (not replaced) into selected cans on save.
- **Tag filter for can list**: `filterTags` state. Clicking a tag in "FILTER LIST BY TAG" section narrows the visible can list. "SELECT VISIBLE" / "DESELECT VISIBLE" toggles only filtered cans.
- `onSave` handler now includes updated `countries` array.

### Key state in BulkUploadModal
```
autoCropQueue: number[]    // indices pending auto-crop
perItemDates: {[idx]: {date?, dateUnknown?}}
```

### Key state in BulkTagModal
```
applyCountries: string[]
filterTags: string[]
visibleCans: Can[]         // derived from filterTags
```


## Session: June 2026 — Collection Page Layout & Card Polish

### Layout reorder (CollectionPage)
New order: Search → **Toolbar (tools + count)** → Tag filter → Country filter → Sort+View → Grid

Previously: Search → Tags → Sort → Countries → Stats+Buttons → Grid

### Toolbar
- Random, Bulk, Bulk Edit, Colors, + Add Can all appear first in a flex row
- Can count / "showing X of Y" moved to the right via `marginLeft: "auto"`
- Clear filters link appears inline next to count when filters are active

### Tag sort toggle
- New `tagSortMode` state (`"alpha"` | `"count"`) in CollectionPage
- Small toggle button `[A→Z]` / `[#]` in the tag filter header — toggles between alphabetical and most-used-first
- `allTags` derived array respects sort mode

### Grid card changes
- Grid uses `repeat(3, 1fr)` — always 3 columns on any screen width
- GridCard background: `#ffffff` (pure white, no cream)
- GridCard border: `#e8e0d8` (subtle warm grey, not the bold cream border)
- GridCard box-shadow: `0 2px 8px #0000000a` (very subtle, no glow)
- GridCard image area background: `#f8f6f3` (off-white, distinct from page white)


## Session: June 2026 — Layout Polish & Dashed Line Removal

### Removed dashed separator lines
- Collection page toolbar row: `borderBottom: 2px dashed` removed
- Wishlist page stats/add row: `borderBottom: 2px dashed` removed
- These were ugly visual dividers with no semantic value

### Wishlist page reordered to match collection
New order: **Toolbar (+ Add Wish · count · clear)** → **Tag filter** → **Country filter** → **Sort + View**
Previously: SortBar first, then countries, then tags, then count/add with dashed line

### Wishlist country filter: flag images added
`FlagImg` component now used in wishlist country buttons (was missing, only collection had it)

### Card style consistency
- `WishGridCard`: `background #ffffff`, `border 2px solid #e8e0d8`, `boxShadow 0 2px 8px #0000000a`
- `WishTileCard`: `background #ffffff`, `border 1.5px solid #e8e0d8`, `boxShadow 0 2px 8px #0000000a`
- Both cards use warm hover: border → `#C8102E`, shadow → `0 10px 26px #C8102E22`
- Wishlist grid: `repeat(3, 1fr)` — 3 columns, matches collection grid


## Session: June 2026 — Pins→DB, Wishlist Pins, Sort, Stripe Removal

### Supabase: pinned table
```sql
CREATE TABLE IF NOT EXISTS pinned (
  can_id TEXT NOT NULL,
  type   TEXT NOT NULL DEFAULT 'can',
  PRIMARY KEY (can_id, type)
);
ALTER TABLE pinned ENABLE ROW LEVEL SECURITY;
CREATE POLICY "allow_all" ON pinned FOR ALL USING (true) WITH CHECK (true);
```
**IMPORTANT**: This table must exist in Supabase. Run the SQL above in the Supabase dashboard SQL editor if pins aren't working. A one-shot API endpoint `api/init-pinned.mjs` was also added (call `/api/init-pinned` once after deploy).

### db.js changes
- Added `getPinned()` — returns all rows from `pinned` table
- Added `pinItem(id, type)` — inserts row, type = 'can' | 'wish'
- Added `unpinItem(id, type)` — deletes row

### App.jsx: collection pinning
- `pinned` state now initialised as `[]` (no longer from localStorage)
- `localStorage cv_pinned` sync effect removed
- `getCans` useEffect now `Promise.all([getCans(), getPinned()])` — loads both together
- `togglePin` is now async, calls `db.pinItem`/`db.unpinItem`, reverts on error

### App.jsx: wishlist pinning (new)
- `pinnedWishes` state + `togglePinWish` async function added to WishlistPage
- `getWishlist` effect upgraded to `Promise.all([getWishlist(), getPinned()])`
- `sorted` = pinned wishes first, then rest sorted normally
- `WishGridCard` / `WishTileCard` accept `pinned` + `onPin` props
- Pin button (📍/📌) shown in top-left of grid card and inline in tile card

### Sort options extended
New options added to `sortCans()` and SortBar:
- `brand` — sorts by first word of name (case-insensitive)
- `price_asc` / `price_desc` — parses numeric price, nulls last
- `countries` — most countries first
Helper functions: `extractBrand(name)`, `parsePrice(price)`
L string keys added: `sortBrand`, `sortPriceAsc`, `sortPriceDesc`, `sortCountries`

### Stripe removal
- `T.stripe` value changed from repeating gradient to `"#f0ece6"` (flat warm grey)
- `ModalShell` background: removed `backgroundImage: T.stripe`, now plain `#ffffff`
- All `background: T.stripe` references replaced with `background: "#f0ece6"` (8 occurrences)
- Edit modal / add modal no longer have visible stripe pattern


## Session: June 2026 — Pinned→DB, Stripes, Sort, Wishlist Pin

### Critical bug fixed: cans showing as placeholders
**Root cause**: `getPinned()` threw an error when the `pinned` table didn't exist yet.
This caused `Promise.all([getCans(), getPinned()])` to reject, falling into the `.catch()` which set `SAMPLE_CANS`.
**Fix**: Load cans first with `db.getCans().then(...)`, then load pinned separately in a non-fatal `.catch(() => {})` block. Same pattern in WishlistPage.

### pinned table (Supabase)
Must be created manually in Supabase SQL editor (see `supabase/migration_pinned.sql`):
```sql
CREATE TABLE IF NOT EXISTS pinned (
  can_id text NOT NULL,
  type   text NOT NULL DEFAULT 'can',
  PRIMARY KEY (can_id, type)
);
ALTER TABLE pinned ENABLE ROW LEVEL SECURITY;
CREATE POLICY IF NOT EXISTS "allow_all" ON pinned FOR ALL USING (true) WITH CHECK (true);
```
`type` is either `'can'` or `'wish'` — one table for both.
db.js exports: `getPinned()`, `pinItem(id, type)`, `unpinItem(id, type)`

### Pinned cans: localStorage → Supabase
- `pinned` state no longer uses localStorage
- `togglePin()` calls `db.pinItem` / `db.unpinItem` with optimistic update + revert on error
- Pins are now cross-device

### Wishlist pinning
- `pinnedWishes` state in WishlistPage, same DB pattern
- `togglePinWish()` handler
- Pinned items float to top of wishlist (sorted separately, prepended)
- `WishGridCard` and `WishTileCard` accept `pinned` + `onPin` props
- Pin button (📍/📌) shown for admin users only

### New sort options (both collection + wishlist)
- Brand (first word of name, alphabetical)
- Price ↑ / Price ↓ (parsed from price field, items without price go last)
- Countries (most countries first)
- `extractBrand(name)` and `parsePrice(p)` helper functions added before `sortCans()`
- L strings added: `sortBrand`, `sortPriceAsc`, `sortPriceDesc`, `sortCountries`

### Stripes fully removed
- `T.stripe` definition changed to plain `"#f8f5f0"` solid color
- ModalShell: `backgroundImage: T.stripe` removed → `background: "#ffffff"`
- Hero/page band: `background: T.stripe` → `background: "#f8f5f0"`
- Nav header: `backgroundImage: repeating-linear-gradient(90deg,...)` removed
- All remaining `T.stripe` references replaced with `#f8f5f0`


## Session: June 2026 — Grid zoom, tag search/roles, bulk auto-crop, wall upload 413 fix, underglow removed

### Grid layout modes + zoom
- `viewMode` now has 4 states: `"grid5"`, `"grid3"` (default), `"grid2"`, `"tile"` (was just `"grid"`/`"tile"` before). Old `?view=grid` URLs/bookmarks map to `grid3` on load for backward compatibility.
- `GRID_MODES` constant array defines zoom order (`grid5 → grid3 → grid2 → tile`).
- `SortBar` renders 4 grid-mode buttons + a `−`/`+` zoom button pair that step through `GRID_MODES`.
- `makeGridZoomWheelHandler(viewMode, setViewMode)` — Ctrl/Cmd+scroll-wheel over the grid area cycles zoom levels. Wired via `onWheel` on a wrapper div around the grid/tile render block in both `CollectionPage` and `WishlistPage`.
- `GridCard` / `WishGridCard` accept a `hideLabel` prop — true when `viewMode === "grid5"`, hides the name label under the can image.

### Tag search + tag roles ("size" tags) + brand-color verification (v1, later redesigned — see next session)
- `loadTagRoles()` / `saveTagRoles()` — localStorage helpers (`cv_tag_roles` key) storing a `{tag: "size"}` map.
- Tag search input + count-sort tie-break fix (`(tagCounts[b]||0) - (tagCounts[a]||0) || a.localeCompare(b)`).
- New sort option `"tag"` added to `sortCans()` — sorts by first tag alphabetically.

### Bulk upload — silent PNG auto-crop, manual recrop only on click
- New helper `autoCropToOpaqueBounds(file)`: for PNG files, scans pixel alpha channel to find the bounding box of non-transparent content, crops to it via canvas, returns a new PNG `File`. Falls back to the original file for non-PNGs, fully-transparent images, already-tight images, or canvas errors.
- `BulkUploadModal.handleFiles` no longer queues every image into a forced `CropModal` popup. Each file is silently auto-cropped in the background; `croppedFile`/`croppedUrl`/`autoCropped` update per-item as each finishes.
- The old `autoCropQueue` state + `useEffect` that popped `CropModal` per-item was deleted. The modal now ONLY opens when the user clicks the ✂️ button on a thumbnail (`setCropIdx(i)`).
- Thumbnails show a green "AUTO" badge when `item.autoCropped` is true.

### Wall upload 413 errors — root cause + fix (v1 — compression-based; later superseded by direct client upload, see next session)
**Root cause**: Vercel serverless functions enforce a hard ~4.5MB request body limit at the infra level (413 before the function code runs). `compressWallPhoto()` existed but was never called; `CropModal` alone targeted 3.9MB, too close to the ceiling.
- v1 fix: lowered crop/compress targets to ~2.2MB and actually called `compressWallPhoto()` before upload. (Superseded — see "Full-quality wall uploads" below.)

### Bug fixed: OrphanCleanupTool was missing wallPhotos
`OrphanCleanupTool` only ever received `cans`/`wishes` as known-URL sources, never `wallPhotos` — meaning every successfully-uploaded wall photo would scan as "orphaned" and be offered for deletion.
- Fixed by passing `wallPhotos={wallPhotos}` into `<OrphanCleanupTool>` in `StatsPage`, with `wallPhotos = []` default, included in both `knownNormalized`/`knownPathnames` sets.
- **If orphan cleanup ever ran before this fix, deleted wall photos cannot be recovered.**

### Underglow removal (v1 — grid cards only; detail modals missed, fixed next session)
Removed the `radial-gradient(ellipse at 50% 30%, ${color}22 ...)` wash from `GridCard`/`WishGridCard`. (The `CanDetailModal`/`WishDetailModal` still had a colored `drop-shadow` version of the same effect — missed in this pass, fixed in the next session below.)


## Session: June 2026 — Brand/Size tag sections, Tag Studio redesign, borderless grid5, full-width grid, full-quality wall uploads, Bebas Neue can names

This session started with a full **re-audit of every requirement from the previous session** against live screenshots — everything from grid zoom/sort/tag-search/size-roles/brand-verification/bulk-auto-crop/wall-413-fix/OrphanCleanupTool was confirmed working correctly in production. Two things were found broken on re-audit and fixed first:

### Underglow — actually fully removed now
Found that `CanDetailModal` (line ~991 area) and `WishDetailModal` still had `filter: drop-shadow(0 10px 24px ${color}66)` / `drop-shadow(0 8px 20px ${color}55)` on the can image — a colored-glow effect equivalent to the radial-gradient removed from grid cards last session, just expressed differently, and missed in that earlier sweep. Confirmed visually from a user screenshot (pink blur around the can image and title pill in the detail modal). Both replaced with neutral `drop-shadow(0 8px 18px #00000022)` (no tag-color tint at all). The tile-mode (`TileCard`) hover border/shadow color tint was deliberately left as-is — it's a minor hover-only interaction, not a static underglow.

### Brand / Other / Size — three-way tag section split (filter UI, not just Tag Studio)
Previously the main tag filter row only separated "size" tags from everything else; brand tags (anything with a color) were mixed in with uncategorized tags. Now both `CollectionPage` and `WishlistPage` compute three groups:
- `brandTagsAll` — role !== "size" AND has a color (custom or `BRAND_COLORS`)
- `otherTagsAll` — role !== "size" AND no color
- `sizeTagsAll` — role === "size"
Each is independently filtered by the tag-search input. The filter UI renders three labeled rows: **BRAND** (`L.brandTagsLabel`) → **OTHER** (`L.otherTagsLabel`, label only shown if brand or size tags exist, to avoid clutter when everything is "other") → **SIZE** (`L.sizeTags`). A single "clear" link next to the search box clears `activeTags` across all three groups at once (moved up from below the tag rows). `customColors` is read via `loadCustomColors()` in `WishlistPage` (it didn't have a colors-state before); `CollectionPage` reuses its existing `customColors` state (was almost double-declared — watch for this if touching that area again).

### Tag Studio — full redesign of the tag color/role modal
Renamed from "Tag Colors" to **"Tag Studio"** with a tabbed layout (`COLORS` / `SIZE ROLES`) instead of 5 stacked full-width sections, to fix the cluttered/dense look from the screenshots. Key changes:
- Tabs replace the old vertical stack of ADD/CUSTOM COLORS/BUILT-IN BRANDS/BRAND TAGS/SIZE TAGS sections — `COLORS` tab holds add-new-color form + your brands list + suggested built-ins + an orange "N tags still without a color or size role" verification banner (replaces the old separate green-checkmark "BRAND TAGS" list, which was redundant with "your brands" — the warning banner alone is the useful signal). `SIZE ROLES` tab holds just the tag-role toggle chips.
- New `SectionLabel` and `TabBtn` sub-components for consistent typography or hierarchy instead of repeating inline uppercase `<p>` tags everywhere.
- Add-color form: tag-name input + hex field + swatches grouped more compactly with a colored circle preview; swatch picker now shows a focus ring (`0 0 0 2px #fff, 0 0 0 4px ${c}`) instead of a solid border swap.
- "Your brands" list rows are flatter (single row: swatch dot, tag name, swatch-picker, hex field, × remove) instead of the old two-row card-per-tag layout.
- Still saves both `customColors` (via `saveCustomColors`) and `tagRoles` (via `saveTagRoles`) on the single "SAVE" button — same persistence as before, just restyled.

### 5-per-row grid — borderless, compact look
`GridCard`/`WishGridCard` now branch their entire card style on `hideLabel` (true only in `grid5` mode): no border, no border-radius beyond a small 6px, no box-shadow, transparent background — just the can image with a subtle `scale(1.06)` hover instead of the lift/border-color animation used in grid3/grid2. The pin button and (for wishlist) image opacity/grayscale treatment are unchanged.

### Full available width on desktop — no longer capped at 5 fixed columns
Root cause: the outermost `<main style={{ maxWidth: 1100, ... }}>` wrapper in the App shell capped literally every page, including the grid, to 1100px — so "5 per row" always meant 5 *specific-sized* cards centered in 1100px, never more, regardless of screen width.
- `<main>`'s `maxWidth` is now conditional: `"none"` on `/` (Collection) and `/wishlist`, `1100` everywhere else (Stats, Can Wall) where a constrained reading width still makes sense for those layouts.
- Inside `CollectionPage`/`WishlistPage`, the controls (search bar, add-can/random/bulk buttons, tag filters, country filter, sort bar) are wrapped in their own `maxWidth: 1100` inner container so they don't stretch edge-to-edge and stay readable on big monitors — only the actual grid/tile rendering area is full-width.
- New `gridColumnsFor(viewMode)` helper replaces the old fixed `repeat(5,1fr)` / `repeat(3,1fr)` templates:
  - `grid5` → `repeat(auto-fill, minmax(110px, 1fr))` — naturally produces more than 5 columns on wide screens instead of 5 oversized cards.
  - `grid3` → `repeat(auto-fill, minmax(170px, 1fr))` — same idea, larger floor.
  - `grid2` → stays a fixed `repeat(2, 1fr)`, since that mode is meant to feel like a deliberate "zoomed in" 2-up view rather than an auto-filling grid.
- Tile-mode lists and the WishlistPage header banner are still individually wrapped at `maxWidth: 1100` so they don't stretch awkwardly even though the page shell itself is unconstrained.

### Full-quality can-wall photo uploads — direct browser-to-Blob client upload
Previous fix (compressing wall photos down to ~2.2MB to dodge Vercel's 413 limit) worked but sacrificed quality. Proper fix this session: upload directly from the browser to Vercel Blob storage using `@vercel/blob/client`'s `upload()`, which completely bypasses the serverless function's ~4.5MB request-body limit (already a dependency at `^0.23.0`, confirmed via `npm view` that it exposes a `./client` subpath export safe for Vite to bundle).
- **New file `api/client-upload-token.mjs`**: generates a short-lived client upload token via `handleUpload()` from `@vercel/blob/client`. Auth is checked inside `onBeforeGenerateToken` by parsing the shared password out of `clientPayload` (JSON-stringified `{auth: ...}`) — **not** a custom header, because `@vercel/blob/client`'s `upload()` does not have a documented way to attach arbitrary headers to its internal `handleUploadUrl` token-fetch request (confirmed via web search — `clientPayload` is the supported mechanism for passing custom data/auth through). `maximumSizeInBytes` set to 25MB as a generous ceiling; `allowedContentTypes` restricted to jpeg/png/webp.
- **`CanWallPage.handleCropped`** now calls `upload()` from `@vercel/blob/client` directly with `handleUploadUrl: "/api/client-upload-token"` and `clientPayload: JSON.stringify({ auth: atob(_PH) })`, getting back a real Blob URL with no serverless body-size involvement. Falls back to the old `compressWallPhoto()` + `/api/upload` route if the direct upload throws for any reason, and falls back further to base64-in-Supabase only if *that* also fails — same nested-fallback spirit as before, just with a much-better-quality happy path now.
- `CropModal` for wall photos: quality raised from `0.92`/`targetKB={2200}` back up to `quality={0.95}`/`targetKB={6000}`, since the upload path is no longer body-size-constrained. (`targetKB` only drives the live size-estimate indicator in the crop UI, not an actual compression loop — confirmed by re-reading `doCrop()`, which just does a single `canvas.toBlob` at the fixed `quality` prop.)
- **Deployment requirement**: `BLOB_READ_WRITE_TOKEN` must be set as an environment variable in Vercel for `api/client-upload-token.mjs` to work (same token Vercel auto-provisions when a Blob store is attached to the project — should already exist since the rest of the app's Blob usage depends on it too, but flagging here since this new endpoint reads it explicitly via `process.env.BLOB_READ_WRITE_TOKEN`).

### Can name font — Bebas Neue
Added `family=Bebas+Neue` to the Google Fonts `@import` (alongside Playfair Display/Satisfy/Oswald). Applied to the **prominent** can-name displays only (not dense admin/utility list rows, which stayed on Playfair Display to avoid Bebas Neue's all-caps wide-tracking look feeling oversized at 12px):
- `GridCard` name label (under the image in grid3/grid2 — hidden entirely in grid5)
- `TileCard` name (row-list view)
- `WishGridCard` / `WishTileCard` equivalents
- `CanDetailModal` / `WishDetailModal` title pill (the big red rounded pill) — was previously `'Satisfy',cursive` (script), now Bebas Neue with `fontWeight: 400` + `letterSpacing: 0.04em` to read as a bold condensed display face rather than a thin one.
- Left untouched: `BulkEditModal`'s item list rows (~line 1530) and the Stats page "anniversary" widget rows (~line 2983) — both dense 12px list rows where the existing Playfair Display reads better.


## Session: June 2026 — Can-name font swap (lowercase support) + tag section reorder

### Can name font — Bebas Neue → Fjalla One (supersedes prior session's note above)
Bebas Neue is an all-caps display face — it has no real lowercase glyphs, so any can name typed in lowercase rendered as small caps instead of true lowercase letters. Replaced with **Fjalla One**, a condensed bold sans-serif with proper lowercase letterforms, keeping the same poster-y display feel.
- Google Fonts `@import` line: `family=Bebas+Neue` → `family=Fjalla+One` (still alongside Playfair Display/Satisfy/Oswald).
- All 6 `fontFamily: "'Bebas Neue',sans-serif"` occurrences swapped to `"'Fjalla One',sans-serif"` via global replace — same call sites as documented above (`GridCard`/`TileCard`/`WishGridCard`/`WishTileCard` name labels, `CanDetailModal`/`WishDetailModal` title pill). `fontWeight: 400` and existing `letterSpacing` left as-is.

### Tag filter panel — Size tags now sort above Other tags
In both tag-filter panels (main Collection page filter bar and the Wishlist page filter bar — these are two separately-coded but structurally identical blocks in `App.jsx`), section render order was Brand → Other → Size. Reordered to **Brand → Size → Other** in both places. No logic changes — `sizeTagsAll`/`brandTagsAll`/`otherTagsAll` derivation (around `tagRoles[t] === "size"` checks) is unchanged, this was purely a JSX reordering of three existing conditional blocks per panel.

## Session: June 2026 — Tighter grid card spacing

### Grid gap reduced (grid2/grid3 and grid5)
Tonda wanted cards packed more closely together with just a little breathing room, across the main Collection grid and the Wishlist grid (both share the same `gridTemplateColumns`/`gap` line, ~line 1992 and ~line 2291 in `App.jsx`).
- Was: `gap: viewMode === "grid5" ? 6 : 10`
- Now: `gap: viewMode === "grid5" ? 3 : 5`
- Applies to grid2/grid3 (gap 10→5) and grid5 (gap 6→3). Tile view is unaffected (separate render branch, not part of this grid container). Column counts/`minmax` floors in `gridColumnsFor()` untouched — only spacing between cells changed.




## Session: June 2026 — One-click "make brand" for uncategorized tags

### Tag Studio: tap an uncategorized tag to instantly color it
In `TagColorModal` (Colors tab), the "verification summary" box that lists tags lacking a color or size role used to just print plain text (`#tag1, #tag2, +N more`). Tonda pointed out manually assigning hex colors per tag is tedious busywork for tags where the specific color doesn't matter.
- Added `makeBrand(tag)` function (next to `updateColor`/`removeColor`, ~line 1592): assigns a tag a color from the `PRESETS` array, preferring a preset not already in use by any existing custom or built-in brand color (falls back to a random pick from the full `PRESETS` list if all 12 are taken). Picked via `Math.random()` — no fixed default color, no color-picker pause.
- The uncategorized-tags warning box now renders each tag as a clickable dashed-border chip (`onClick={() => makeBrand(tag)}`) instead of static comma-joined text. Clicking moves the tag into "YOUR BRANDS" immediately (it now has a `colors[tag]` entry so it qualifies via `coloredTags`), where it can be re-colored normally via the existing swatch/hex picker like any other custom brand tag.
- No new persistence layer — `makeBrand` writes into the same `colors` state that already gets saved via `saveCustomColors(colors)` on the modal's SAVE button, so behavior is consistent with manually adding a color.
- Decision: random preset color on click (not a fixed default, not auto-opening the picker) — Tonda confirmed this in-session since exact color rarely matters and it can always be changed after.

## Session: June 20, 2026 — Sort by size (asc/desc)

### New sort options: Size ↑ / Size ↓
Added size-based sorting to the shared `sortCans()` function and `SortBar` component, used identically by both Collection and Wishlist views (single shared function, no duplicated logic).

- **`parseSizeMl(tag)`** (new helper, next to `parsePrice`, ~line 741): extracts a numeric volume from a size-tag string and normalizes to milliliters so cans/wishes with different units (`330ml`, `0.5l`, `33cl`, `12oz`, `12 fl oz`) sort correctly against each other on one numeric axis. Regex: `/([\d.]+)\s*(ml|cl|l|oz|fl\.?\s?oz)?/`, handles comma-decimals (`0,5l` → `.` normalized first) and is case-insensitive. Unit defaults to `ml` if no unit suffix is present. Conversions: `l`→×1000, `cl`→×10, `oz`/`fl oz`→×29.5735.
- **`getSizeMl(can, tagRoles)`** (new helper): finds the can's tag where `tagRoles[tag] === "size"` (the existing size-tag-role mechanism from Tag Studio) and runs it through `parseSizeMl`. Returns `null` if the can has no size tag or it doesn't parse.
- **`sortCans(cans, sort, tagRoles = {})`**: added a third parameter, `tagRoles` (defaults to `{}` so any other unconsidered call site won't break). Two new sort branches:
  - `"size_asc"` — smallest size first
  - `"size_desc"` — largest size first
  - Cans with no parseable size tag sort to the end in both directions; ties (or two unparseable cans) fall back to `a.name.localeCompare(b.name)` for stable, predictable ordering.
- **`SortBar`**: added `{ v: "size_asc", l: L.sortSizeAsc }` and `{ v: "size_desc", l: L.sortSizeDesc }` to the `sorts` array, positioned after Tag and before Price (Newest/Oldest/A-Z/Z-A/Brand/Tag/**Size↑/Size↓**/Price↑/Price↓/Countries).
- **Call sites updated** to pass `tagRoles` (both already had it in scope as local state from `loadTagRoles()`):
  - Collection view: `sortCans(baseFiltered.filter(...), sort, tagRoles)` (~line 1851)
  - Wishlist view: `sortCans(wishFiltered.filter(...), sort, tagRoles)` (~line 2171)
- **Translations**: added `sortSizeAsc`/`sortSizeDesc` to both Czech (`"Velikost ↑"` / `"Velikost ↓"`) and English (`"Size ↑"` / `"Size ↓"`) locale objects.
- No new persistence, no schema change — relies entirely on the existing size-tag-role mechanism (a can's size is just whichever of its tags has `tagRoles[tag] === "size"` set in Tag Studio). Cans without a size tag assigned simply sort last under either size option.


## Session: June 20, 2026 — dd/mm/yyyy dates, bulk tag autocomplete, tag-meta moved to Supabase, collapsible Other tags

### ⚠️ Action required: run SQL manually
This session adds a new `tag_meta` table. **Tonda must run the SQL in the "tag_meta table" block under Useful SQL (above) once in the Supabase SQL editor.** Until that's done, tag colors/size-roles keep working exactly as before (localStorage-only, device-specific) — nothing breaks, but the cross-device fix below won't take effect until the table exists and Tag Studio's SAVE button is pressed once to seed it.

### Date format → dd/mm/yyyy everywhere
New helpers `fmtDate(ts)` (full `dd/mm/yyyy`) and `fmtDateShort(ts)` (`dd/mm`, no year, for tight spaces) added next to the other date helpers (~line 120). Replaced every `new Date(...).toLocaleDateString("en-GB", {...})` call site (there were 6 — detail modal "ADDED …" line, tile-card row date, wall-photo caption date, Stats NEWEST/OLDEST stat cards, Stats "On This Day" line). Native `<input type="date">` pickers are untouched by this — those still render per browser/OS locale, only the **displayed** dates changed format.

### Root-cause fix: tag colors & size-roles now sync via Supabase (`tag_meta` table)
**The actual bug behind "size tags don't show separately on not-signed-in mobile":** `customColors` (Tag Studio hex colors) and `tagRoles` (which tags are marked "size") were stored **only** in `localStorage` (`cv_tag_colors` / `cv_tag_roles` keys) — never in Supabase. A signed-out visitor on a different device/browser has empty localStorage, so `tagRoles[tag] === "size"` is never true for them, and the SIZE section of the tag filter never renders — it's not a CSS/mobile-width bug, it's a per-device-only data bug that happens to be most visible on a phone that never ran Tag Studio.
- **New Supabase table `tag_meta`** (single row, `id = 'global'`, columns `colors jsonb` and `roles jsonb`) — same shape as the old localStorage blobs, just centralized. Pattern mirrors the existing `pinned` table: non-fatal fetch with `.catch(() => {})`, so a missing table degrades gracefully back to old localStorage-only behavior instead of breaking anything.
- **`db.js`**: added `getTagMeta()` (returns `{colors, roles}`, defaults to `{}`/`{}` if no row yet) and `saveTagMeta({colors, roles})` (upsert via `Prefer: resolution=merge-duplicates`).
- **`CollectionPage`** and **`WishlistPage`**: both now call `db.getTagMeta()` right after their main data load (same spot/pattern as `db.getPinned()`), and on success overwrite local `customColors`/`tagRoles` state *and* re-cache to localStorage via `saveCustomColors`/`saveTagRoles` — so the page paints instantly from whatever's cached locally, then upgrades to the synced version a moment later once Supabase responds.
- **`tagRoles`** in both pages changed from a setter-less `useState` to a normal `[tagRoles, setTagRoles]` pair (previously it was never updated after initial load — now it needs to be, to receive the Supabase value).
- **`StatsPage`**: added a `customColors` state (was a bare `loadCustomColors()` call inline in the render body); fetches `tag_meta` the same non-fatal way so the brand-breakdown chart's colors also stay in sync. The redundant second inline `loadCustomColors()` call inside the "On This Day" block was removed — it now just uses the component-level state.
- **`TagColorModal`**: now accepts `tagRoles` as a prop (`initialTagRoles`) instead of reading `loadTagRoles()` directly, so it always starts from the freshest in-memory state rather than a potentially-stale localStorage snapshot. Its SAVE button now does three things instead of two: `saveCustomColors`/`saveTagRoles` (localStorage, unchanged) **plus** `db.saveTagMeta({colors, roles: tagRoles}).catch(() => {})` (new — pushes to Supabase, non-fatal so a save still "succeeds" locally even if the table doesn't exist yet). `onSave` callback signature changed from `onSave(colors)` to `onSave(colors, tagRoles)` — the call site in `CollectionPage` now does `onSave={(colors, roles) => { setCustomColors(colors); setTagRoles(roles); }}`.

### Bug fixed: Tag Studio / Add-Edit / Bulk Upload were only ever shown "Other" tags, never Brand/Size tags
Separately from the sync issue above, found that `allTags` inside `CollectionPage`/`WishlistPage` is the **filtered "Other" tag list** (tags with no color and no size role — see the three-way split from the June 2026 "Brand/Size tag sections" session above), not the full tag list. Several call sites were passing this narrowed `allTags` where the *complete* tag list (`allTagsRaw`) was actually needed:
- `<TagColorModal allTags={...}>` — was getting only "Other" tags, so Tag Studio's own uncategorized-tags list and autocomplete-adjacent logic never saw tags that already had a color/role. Fixed to `allTagsRaw`.
- `<AddEditModal allTags={...}>` (×4 call sites: Collection add, Collection edit, Wishlist add, Wishlist edit) — meant the tag-name autocomplete dropdown in the Add/Edit form could never suggest an existing brand or size tag, only ever "other" ones. This is most of what was meant by "brand and size tag recommendations" not working. Fixed to `allTagsRaw` at all 4 sites.
- `<BulkUploadModal allTags={...}>` — same issue for the bulk-upload shared-tag autocomplete. Fixed to `allTagsRaw`.
- `<BulkTagModal>` was unaffected — it already derives its own `allTags` straight from `cans.flatMap(c => c.tags)`, no filtering.

### Bulk tag autocomplete — Google-style ranked suggestions, added where missing entirely
Per Tonda's direction: bulk tag recommendations should look like normal autocomplete (Google-style: type a few letters, get a dropdown ranked by relevance), and brand/size tags need to show up in that dropdown like any other tag (covered by the `allTagsRaw` fix above — no separate visual treatment for brand/size inside the dropdown itself).
- **New shared ranking logic** — `rankTagMatches(query, exclude)` inside `BulkUploadModal` and an equivalent inline version in `AddEditModal`/`BulkTagModal`: tags whose name **starts with** the typed text are ranked before tags that merely **contain** it elsewhere, both groups alphabetized within themselves, capped at 6 results. This replaces the previous plain `tags.filter(t => t.includes(low))` (no ranking, so "330ml" and "limited-330ml" would tie arbitrarily by array order).
- **`AddEditModal`**: `getTagSuggestions` upgraded to the same starts-with/contains ranking (was previously substring-only).
- **`BulkUploadModal` shared tags input**: same upgrade, no UI changes (already had a dropdown).
- **`BulkUploadModal` per-item tag input**: previously had **zero** autocomplete — just a bare text input + "+" button, despite the shared-tags input right above it having a full dropdown. This was the main "doesn't work in bulk general tags" complaint. Added `perTagSuggestions` state (`{idx: [tag,...]}`), `getItemTagSuggestions(i, q)`, and a positioned dropdown identical in spirit to the shared one (Enter/comma to add, Escape to dismiss, ArrowDown to pick the top suggestion, onBlur with a 150ms delay so the onMouseDown on a suggestion fires before the input blurs and closes the list). `addItemTag(i, val)` now optionally takes a value directly (for click-to-add from the dropdown) instead of only ever reading from `perTagInput` state.
- **`BulkTagModal` "+ TAGS TO ADD" input**: previously had **zero** autocomplete as well. Added `tagSuggestions` state + the same `getTagSuggestions`/ranked-dropdown pattern (green-tinted hover to match this modal's "add" color scheme vs. the red used elsewhere). `addApplyTag(val)` similarly takes an optional direct value now.

### Collapsible "Other" tags section (mobile space fix)
New reusable component `CollapsibleOtherTags` (defined right after `TagPill`, ~line 678) replaces the old plain `<div>` + `.map()` block for the "Other" tag group in **both** the Collection and Wishlist tag filter panels (these are still the two separately-coded-but-structurally-identical blocks — both updated).
- Collapses to the first 6 tags (`previewCount`) with a `▼ +N more` dashed chip once there are more than 8 tags total (`collapseAt`) — both thresholds are props with those defaults, not hardcoded, in case Tonda wants to tune them later.
- Clicking the chip expands to show all tags and the chip becomes `▲ show less`.
- Below the threshold (≤8 "Other" tags), renders exactly as before — no chip, no behavior change for collections that don't have a tag-heavy "Other" bucket yet.
- This isn't actually mobile-specific in implementation (no `window.innerWidth`/media-query check) — it collapses based on tag *count*, which is what actually causes the "takes up half the page" problem, and that problem scales with screen width anyway (narrower screens wrap more tags per row → more vertical space per tag). Simpler and more robust than a viewport-width check, and it also tidies up desktop for vaults with a lot of loose/uncategorized tags.

### Files touched
- `src/App.jsx` — all of the above
- `src/db.js` — added `getTagMeta()` / `saveTagMeta()`
- `CLAUDE.md` — this section + `tag_meta` added to the Supabase Tables reference and Useful SQL


## 2026-06-21 — Removed price feature entirely

Tonda asked to remove price sorting and the concept of price information entirely, including from the wishlist.

### Changes (`src/App.jsx`)
- **Sort options**: removed `price_asc` / `price_desc` entries from the `SortBar` sort list.
- **`parsePrice()`**: deleted (was only used by the price sort comparators).
- **`sortCans()`**: removed the `price_asc` / `price_desc` comparator branches.
- **`AddEditModal`**: removed `price` state, the "PRICE (optional)" input field, and `price` from the object passed to `onSave`.
- **Detail views**: removed the `💰 {can.price}` line from the Collection detail modal and the `💰 {wish.price}` line from the Wishlist detail modal.
- **Wishlist usages of `AddEditModal`**: `extraFields` changed from `["note","price"]` to `["note"]` (both the "add" and "edit" call sites).
- **Mark-found flow**: removed `price: ""` from the new can object created when a wishlist item is marked as found.
- **i18n**: removed the `price` label key and `sortPriceAsc` / `sortPriceDesc` keys from both the Czech and English `L` objects.

### Changes (`src/db.js`)
- **`upsertCan` / `upsertWish`**: stopped sending `price` in the payload.
- **`rowToCan` / `rowToWish`**: stopped reading `price` off the Supabase row.
- The underlying `price` column in Supabase (`cans` / `wishlist` tables) was **not** dropped — the app simply no longer reads or writes it. If Tonda wants the column gone too, that's a manual `ALTER TABLE ... DROP COLUMN price` in the Supabase SQL editor (not done here since it's a schema change with no app-side urgency).

### Files touched
- `src/App.jsx`
- `src/db.js`
- `CLAUDE.md` — this section


## 2026-06-21 — Average can color (auto) + "Sort by Color"

Tonda asked for the average color of each can to be detected automatically (excluding the white `#ffffff` border) and a new "By color" sort option.

### New: `avgColor` field on cans/wishes
- **`computeAvgColor(source)`** (`src/App.jsx`, near the other canvas helpers): samples a downscaled 60×60 canvas of the photo, skips near-white pixels (r,g,b all ≥ 235 — catches the white padding `compressCanPhoto` adds) and skips near-transparent pixels (alpha < 16, for PNGs), then averages the rest into a `#rrggbb` hex string. Accepts a `File`/`Blob` *or* an already-loaded `HTMLImageElement` (the backfill tool passes an Image directly to avoid a redundant load).
- **`loadImageCrossOrigin(url)`**: loads a remote Blob-storage URL into an `Image` with `crossOrigin="anonymous"` so canvas can read its pixels (needed for backfilling — Vercel Blob serves CORS headers by default, so this works without extra config).
- Computed at upload time, reusing the already-compressed JPEG (no extra fetch):
  - **`AddEditModal.handleCropped`** (single add/edit): fires `computeAvgColor(compressed)` right after compression, stored in new `avgColor` state, included in the object passed to `onSave`.
  - **`BulkUploadModal.uploadAll`**: same — computed per-item from the compressed blob before/alongside the `/api/upload` call, included in `onSave({ ..., avgColor })`.
  - **Mark-found flow** (Wishlist → Collection): carries `wish.avgColor` over to the new can object instead of dropping it.
  - **Duplicate/copy** and the **folder-migration re-upload tool**: both already spread the original object (`{ ...can }` / `{ ...item, image: newUrl }`), so `avgColor` survives automatically since the photo pixels don't change.

### New: "By Color" sort
- **`hexToHsl(hex)`**: standard hex→HSL conversion, returns `[h, s, l]` or `null` for invalid/missing hex.
- **`colorSortKey(hex)`**: buckets into `[0, hue, lightness]` for saturated colors and `[1, 0, lightness]` for near-grayscale (`s < 12`) so grays sort together (black→white) at the end instead of scattering randomly (hue is meaningless at s≈0).
- **`sortCans()`**: new `"color"` branch sorts by `colorSortKey`, hue bucket first, then lightness, then name as tiebreak; cans with no `avgColor` sort last.
- Added to `SortBar`'s sort list as `{ v: "color", l: L.sortColor }`, positioned after the size sorts. i18n: `sortColor` = "Barva" (CZ) / "Color" (EN).

### New: "🎨 Recompute Colors" backfill tool
Since `avgColor` is a new field, every can/wish added before this session has `avgColor = null`. Added an admin-only utility modal (`RecomputeColorsModal`, defined just above `TagColorModal`) reachable via a new toolbar button next to "🎨 Colors" (Collection page only):
- On open, fetches the current wishlist itself via `db.getWishlist()` (Collection page doesn't otherwise have wishlist state) and combines with the `cans` prop to find every item with an `image` but no `avgColor`.
- "▶ START" loops through them sequentially: `loadImageCrossOrigin` → `computeAvgColor` → save (`onSaveCan` prop for cans, which wraps `saveCan(can, { closeModal: false, refetch: false })`; direct `db.upsertWish` for wishes since there's no parent wish state to update optimistically).
- Shows a progress bar + scrollable log (✅/⚠️ per item) and a "done" state. Items already colored aren't touched — safe to re-run any time (e.g. after adding cans some other way that skipped color computation).
- i18n: `recomputeColors` = "🎨 Dopočítat barvy" (CZ) / "🎨 Recompute Colors" (EN).

### Supabase schema change required (manual step)
**`avg_color` column does not exist yet — Tonda needs to run this in the Supabase SQL editor before colors will actually persist:**
```sql
ALTER TABLE cans ADD COLUMN IF NOT EXISTS avg_color text;
ALTER TABLE wishlist ADD COLUMN IF NOT EXISTS avg_color text;
```
Until this is run, `db.upsertCan`/`upsertWish` will send `avg_color` in the payload and Supabase will reject or silently ignore it depending on PostgREST config — newly added cans won't actually save a color, and "Sort by color" will have nothing to sort by. After running the migration, use "🎨 Recompute Colors" once to backfill every existing can/wish; new uploads compute it automatically going forward.

### Changes (`src/db.js`)
- **`upsertCan` / `upsertWish`**: now send `avg_color: can.avgColor || null` / `wish.avgColor || null`.
- **`rowToCan` / `rowToWish`**: now read `avgColor: r.avg_color || null` off the Supabase row.

### Files touched
- `src/App.jsx` — `computeAvgColor`, `loadImageCrossOrigin`, `hexToHsl`, `colorSortKey`, `sortCans` color branch, `SortBar` color option, `AddEditModal` avgColor state + save, `BulkUploadModal` avgColor compute + save, mark-found avgColor carry-over, new `RecomputeColorsModal` component + toolbar button + modal dispatch, i18n (`sortColor`, `recomputeColors` in both CZ/EN)
- `src/db.js` — `avg_color` read/write in both can and wish converters/upserts
- `CLAUDE.md` — this section


---

## 2026-06-22 — Auto-delete replaced photo blob + fix auto-crop race overwriting manual crops

### Bug 1: Old photo not deleted when replaced
When editing a can (or wishlist item) and changing its photo via "✂️ CHANGE & RE-CROP", the new photo was uploaded to Vercel Blob but the **old** photo blob was never deleted — orphaned files accumulated in storage indefinitely.

**Fix (`src/App.jsx`):**
- New helper `deleteOldBlobIfReplaced(oldUrl, newUrl)` (defined near `compressCanPhoto`/`autoCropToOpaqueBounds`): fire-and-forget POST to `/api/delete` with `{ url: oldUrl }`. No-ops if there's no old URL, old === new, or the old "URL" is actually a local `data:` URL (the failed-upload fallback path) since there's nothing to delete server-side in that case. Errors are swallowed — cleanup is best-effort and must never block the UI or surface an error to the user over a photo that already saved successfully.
- Wired into `AddEditModal.handleCropped` (the single-can add/edit photo flow): captures `oldImage = image` before the new upload starts, then calls `deleteOldBlobIfReplaced(oldImage, url)` right after the new blob URL comes back from `/api/upload`.
- `api/delete.mjs` already existed (takes `{ url }`, calls `@vercel/blob`'s `del()`) but was unused until now — no backend changes needed.
- Scope: this only applies to the **edit-existing-photo** flow (`AddEditModal`), since that's the only place where an old blob URL is genuinely being replaced. The Bulk Upload queue and Wall Photo "add" flow are both net-new uploads (no prior blob to clean up), and the Wishlist "mark as found" flow uploads a brand-new found-photo rather than replacing an existing one.

### Bug 2: Auto-crop race condition stomping manual crops
In the Bulk Upload modal, every PNG added to the queue is silently auto-cropped to its opaque bounds in the background (`autoCropToOpaqueBounds`, fire-and-forget per item). If the user manually re-cropped an item (✂️ button → `CropModal` → `handleCropped`) *before* that background auto-crop promise resolved, the auto-crop's `.then()` callback would unconditionally overwrite `croppedFile`/`croppedUrl`/`autoCropped`, silently discarding the manual crop and reapplying the stale auto-crop result on top.

**Fix (`src/App.jsx`, `BulkUploadModal.handleFiles`):** the auto-crop `.then()` callback now checks the *current* queue state at resolution time — if `it.croppedFile` is already set (because the user manually cropped it, or a duplicate auto-crop already landed), it leaves the item untouched instead of overwriting it. Manual crops always win once they've happened; auto-crop can only ever apply to an item that hasn't been touched yet.

### Files touched
- `src/App.jsx` — new `deleteOldBlobIfReplaced` helper; `AddEditModal.handleCropped` now calls it after a successful re-upload; `BulkUploadModal.handleFiles` auto-crop callback now guards against overwriting an already-cropped item
- `CLAUDE.md` — this section

---

## 2026-06-25 — Fix inverted zoom +/- buttons in grid view toolbar

### Bug: zoom buttons did the opposite of their labels
In the `SortBar` view-mode toolbar, the `−`/`+` buttons next to the grid-mode icons (▦ grid5 / ⊞ grid3 / ▣ grid2 / ▤ tile) were wired backwards relative to their "Zoom out"/"Zoom in" titles and the universal zoom convention (zoom in = bigger, zoom out = smaller/more-at-once):
- `−` ("Zoom out") moved `curIdx + 1`, i.e. toward `tile` — which is actually **bigger** cards.
- `+` ("Zoom in") moved `curIdx - 1`, i.e. toward `grid5` — which is actually **smaller** cards.

So clicking `+` shrank the cards and clicking `−` enlarged them — the opposite of what the icons and tooltips implied. The Ctrl/Cmd+scroll wheel handler (`makeGridZoomWheelHandler`) had the identical bug: "scroll up = zoom in" was coded to move toward `grid5` (smaller).

**Fix (`src/App.jsx`):**
- `SortBar`: swapped the click targets — `−` now does `curIdx - 1` (toward `grid5`, smaller cards, gated by `canZoomIn`), `+` now does `curIdx + 1` (toward `tile`, bigger cards, gated by `canZoomOut`). Icons/positions unchanged, only the targets swapped.
- `makeGridZoomWheelHandler`: swapped the deltaY branches to match — scroll up now moves `idx + 1` (zoom in / bigger), scroll down now moves `idx - 1` (zoom out / smaller).
- Single shared `SortBar`/wheel-handler used by both Collection and Wishlist views, so the fix applies to both automatically.

### Files touched
- `src/App.jsx` — `SortBar` zoom button handlers, `makeGridZoomWheelHandler`
- `CLAUDE.md` — this section

---

## 2026-07-22 — Narrow tag filter options based on active tag selection

### Feature: tag filter panel now narrows as you filter
Previously, selecting a tag in the tag filter bar (Collection or Wishlist) left every other tag visible as an option, even ones that had zero overlap with the currently filtered cans/wishes. Now the tag option list narrows to only tags that actually co-occur with the items matching the currently active tag(s), so each additional tag selection progressively narrows the remaining choices.

**Implementation (`src/App.jsx`):**
- **Collection view:** added `cansForTagOptions` — when `activeTags.length > 0`, this is `cans` filtered to only those matching every active tag; otherwise it's all `cans`. `allTagsRaw` (the source for brand/size/other tag buckets) is now built from `[...activeTags, ...cansForTagOptions.flatMap(c => c.tags)]` (deduped) instead of all cans' tags — the spread of `activeTags` guarantees currently-selected tags stay visible/clickable (to deselect) even in edge cases. `tagCounts` was also switched to derive from `cansForTagOptions` so the counts shown next to each tag pill reflect the narrowed set, not the full collection.
- **Wishlist view:** identical pattern — added `wishesForTagOptions`, rebuilt `allTagsRaw` and `tagCounts` from it the same way.
- No changes to the actual filtering logic (`baseFiltered`/`wishFiltered` `matchTags` conditions) — those already required all active tags to match; this change only affects which tags are *offered* as further filter options.
- No new i18n strings needed.

### Files touched
- `src/App.jsx` — `Collection` component (`cansForTagOptions`, `allTagsRaw`, `tagCounts`), `Wishlist` component (`wishesForTagOptions`, `allTagsRaw`, `tagCounts`)
- `CLAUDE.md` — this section

## 2026-07-25 — Prevent backdrop-click-to-close on Add/Edit and Bulk Upload modals

### Feature: clicking outside the modal no longer closes it during upload
Previously, `ModalShell` closed on any click on the dark backdrop (`onClick={onClose}` on the outer fixed div), which meant an accidental click outside the modal while adding a can or doing a bulk upload would discard in-progress entries. Added an opt-in `preventBackdropClose` prop to `ModalShell`; when true, the backdrop `onClick` is disabled entirely (the outer div's `onClick` becomes `undefined`), so the modal can only be closed via the × button or explicit Cancel/Done actions.

**Implementation (`src/App.jsx`):**
- `ModalShell({ onClose, children, T, preventBackdropClose = false })` — backdrop div now uses `onClick={preventBackdropClose ? undefined : onClose}`.
- `AddEditModal` (covers both normal "Add a Can"/"Add to Wishlist" and Edit flows, collection + wishlist) now renders `<ModalShell onClose={onClose} T={T} preventBackdropClose>`.
- `BulkUploadModal` now renders `<ModalShell onClose={onClose} T={T} preventBackdropClose>`.
- All other modals (delete confirm, Tag Studio, wall photo add, etc.) are unchanged and still close on backdrop click.
- No new i18n strings needed.

### Files touched
- `src/App.jsx` — `ModalShell`, `AddEditModal`, `BulkUploadModal`
- `CLAUDE.md` — this section

---

## 2026-07-25 — Confirm before exiting Add/Edit and Bulk Upload modals

### Feature: × close button now asks for confirmation on these two modals
Follow-up to the backdrop-click-disable change earlier today. Since the × button is now the only way to close the Add/Edit and Bulk Upload modals, added a native `window.confirm()` prompt before the close actually happens, so an accidental click on × doesn't silently discard an in-progress entry or upload queue.

**Implementation (`src/App.jsx`):**
- `ModalShell` gained a `confirmClose` prop (string message, default `null`). Internally it now uses a `handleClose` wrapper: if `confirmClose` is set, it calls `window.confirm(confirmClose)` and only proceeds to the real `onClose` if the user confirms. Both the × button and the (already-disabled-when-`preventBackdropClose`) backdrop click route through `handleClose`.
- `AddEditModal` passes `confirmClose="Discard your changes and close?"`.
- `BulkUploadModal` passes `confirmClose="Discard this bulk upload and close?"`.
- The "DONE — CLOSE" button shown after a bulk upload finishes (`allDone` state) still calls `onClose` directly — no confirmation, since that's a completed/successful action, not an accidental exit. Same for the REMOVE (delete) button in Add/Edit — deletion itself is the confirmed intent.
- No new i18n strings — this component's strings are hardcoded English already (T here is the color theme, not the L translation object), consistent with existing pattern in `AddEditModal`/`BulkUploadModal`.

### Files touched
- `src/App.jsx` — `ModalShell`, `AddEditModal`, `BulkUploadModal`
- `CLAUDE.md` — this section

---

## 2026-08-09 — Offline support (PWA): service worker + IndexedDB cache + wifi-gated sync

### Feature: browse the collection offline, only re-download over wifi (Android)
Tonda has CanVault installed as a PWA on Android Chrome and wanted to browse cans without a connection, and avoid burning mobile data — new cans/images should only sync when on wifi.

**New files:**
- `src/offlineDb.js` — small IndexedDB key/value wrapper (`idbGet`/`idbSet`) plus `cachedFetch(key, fetchFn)`, which:
  - Offline (`navigator.onLine === false`): always serves from IndexedDB cache; throws only if nothing has ever been cached for that key.
  - Online but **not** on wifi (`navigator.connection.type !== "wifi"`): serves cache if present (saves mobile data); falls through to network only if cache is empty (so first load isn't blank).
  - Online on wifi, or on a platform where wifi can't be detected (iOS Safari, desktop — `navigator.connection` unsupported/no `.type`): fetches fresh and refreshes the cache. We default to "allow sync" when we can't detect network type, rather than silently withholding updates.
  - `isOnWifi()` — reliable on Android Chrome via the Network Information API's `connection.type`; not supported on iOS/desktop (documented limitation).
- `public/sw.js` — service worker, two strategies:
  - Images (can/wishlist/wall photos from Vercel Blob, flag icons from flagcdn.com): cache-first, so once viewed a photo never needs re-downloading.
  - App shell (JS/CSS/HTML): network-first with cache fallback, and offline navigations fall back to cached `/index.html` (SPA-safe).
  - Explicitly ignores `*.supabase.co` and `/api/*` — those are left to `db.js`'s own offline/wifi logic and to the app's existing `.catch(() => {})` handling, so failure behavior there is unchanged.
- `public/manifest.json` — proper PWA manifest (`display: standalone`, uses existing `can.svg` as icon) so "Add to Home Screen" installs a real standalone app rather than just a browser shortcut.

**Changed files:**
- `src/db.js` — `getCans()`, `getWishlist()`, `getPinned()`, `getTagMeta()` now go through `cachedFetch(key, ...)`. Write functions (`upsertCan`, `deleteCan`, etc.) are untouched — **known limitation:** if you add/edit a can and go offline before the next successful `getCans()` fetch, that change won't appear in the offline cache until you're back online once. Not handled to keep this change low-risk; can be added later (update the relevant IndexedDB key optimistically on write) if it becomes annoying in practice.
- `src/main.jsx` — registers `/sw.js` on `window.load`, wrapped in a feature check + `.catch(() => {})` so registration failure can't break the app.
- `index.html` — added `<link rel="manifest">`, `theme-color`, and `apple-mobile-web-app-*` meta tags.
- `src/App.jsx` — added a small self-contained `OfflineBadge` component (own `online`/`offline` event listener, no shared state with the rest of the app) rendered at the root, showing a small pill at the bottom of the screen ("OFFLINE — SHOWING SAVED DATA" / Czech equivalent) only when `navigator.onLine` is false. Everything else in `App.jsx` is unchanged.

### Why this is low-risk
- All new logic lives in new, isolated files (`offlineDb.js`, `sw.js`, `manifest.json`) or small additive wrappers around existing `db.js` functions — no existing call sites, business logic, or component trees were restructured.
- `cachedFetch` degrades to "just fetch, same as before" whenever IndexedDB/`navigator.connection` are unavailable — try/catch wrapped throughout `offlineDb.js`.
- The service worker explicitly excludes Supabase/API traffic, so the app's existing network error handling is untouched.
- Validated `App.jsx`, `db.js`, `main.jsx`, `offlineDb.js`, `sw.js` with both `@babel/parser` and `esbuild` before pushing; verified pushed content byte-for-byte against local files via the GitHub Contents API after push.

### Known limitations
- Wifi detection (`connection.type`) only works on Android Chrome. iOS Safari / desktop Chrome always "allow sync" since the browser can't report connection type.
- No manual "Sync now" button yet — sync happens automatically whenever `getCans`/`getWishlist`/etc. run while on wifi. Could add one if useful.
- No cache invalidation on write — see limitation note under `src/db.js` above.
- App icon in the manifest reuses the existing `can.svg`; no dedicated maskable/multi-size PNG icon set yet.

### Files touched
- `src/offlineDb.js` — new
- `public/sw.js` — new
- `public/manifest.json` — new
- `src/db.js` — `getCans`, `getWishlist`, `getPinned`, `getTagMeta`
- `src/main.jsx` — service worker registration
- `index.html` — manifest link + PWA meta tags
- `src/App.jsx` — `OfflineBadge` component + render call
- `CLAUDE.md` — this section

---

## 2026-08-09 — "Sync now" button + "last synced" indicator

### Feature: manual sync control, follow-up to offline support above
Added a way to force a fresh sync on demand and see when data was last synced, since the earlier offline work synced automatically/silently.

**Changed files:**
- `src/offlineDb.js` — `cachedFetch` now also writes an IndexedDB `lastSync` timestamp (`Date.now()`) on every successful fresh fetch, not just on manual sync.
- `src/db.js` — added `forceSync()` (fetches `cans`, `wishlist`, `pinned`, `tag_meta` in parallel, ignoring the wifi gate, and writes all four + `lastSync` to IndexedDB) and `getLastSyncTime()` (reads the `lastSync` key).
- `src/App.jsx` — new self-contained `SyncStatus` component: shows "SYNCED: Xm ago" (bilingual) and a "🔄 SYNC NOW" button. On click, calls `db.forceSync()`; on success shows a checkmark then reloads the page after ~700ms so the freshly-synced data actually appears (simplest correct way to refresh without restructuring each page's own data-loading `useEffect`s). Shows "offline" inline if tapped while offline, "failed" if the network request errors. Rendered inside the existing mobile hamburger menu, above the admin sign-in section.

### Why this is low-risk
- `forceSync()` is purely additive — existing `getCans`/`getWishlist`/`getPinned`/`getTagMeta` and their wifi-gating logic are untouched.
- `SyncStatus` reads/writes only its own local state plus the `lastSync` IndexedDB key; it doesn't touch `cans`/`wishes`/other app state directly, so it can't corrupt anything — worst case (sync fails) it just shows "failed" and last-known sync time stays as-is.
- Validated `App.jsx` (babel + esbuild), `db.js`, `offlineDb.js` (esbuild) before pushing; verified pushed content byte-for-byte against local files after push.

### Files touched
- `src/offlineDb.js` — `cachedFetch` now stamps `lastSync`
- `src/db.js` — `forceSync`, `getLastSyncTime`
- `src/App.jsx` — `SyncStatus` component + render call in mobile menu
- `CLAUDE.md` — this section

---

## 2026-08-09 — Fix: offline showed "site not reachable" (Android install issue)

### Root cause
Tonda reported that offline mode wasn't working at all — Chrome just showed "site not reachable" instead of the cached app. Most likely cause: the manifest only listed `can.svg` (an SVG icon) as the app icon. **Android Chrome's PWA installability check generally requires a real PNG icon (192px and 512px)** to generate a proper WebAPK and fully install the app; SVG-only icons can cause the "install" to silently degrade to a plain bookmark shortcut with no working offline shell behind it — which matches this exact symptom (app icon exists on the home screen, but offline = browser error page, not our cached app).

### Fix
- Generated real PNG icons (`public/icon-192.png`, `public/icon-512.png`, `public/icon-512-maskable.png`) from the existing `can.svg` artwork, rendered on an opaque dark background (transparent PNG icons get an ugly default white circle on Android).
- `public/manifest.json` — icons array now points to the PNG files (`any` + a separate `maskable` variant) instead of the SVG.
- `index.html` — `apple-touch-icon` also updated to the PNG.
- `public/sw.js` — bumped `SHELL_CACHE` to `v2`, and now precaches `/`, `/index.html`, `/manifest.json`, and both main icons directly in the `install` event (`cache.addAll(...)`), instead of relying entirely on requests happening to pass through the fetch handler first. This makes the offline shell available right after the first successful install, not dependent on which routes happened to be visited first.

### What Tonda needs to do to pick this up
Since the previous "install" likely wasn't a real PWA install:
1. Remove the current CanVault icon from the home screen.
2. Open **canvault.vercel.app in Chrome** (not the old icon) while on wifi, and let it fully load.
3. Use Chrome's menu → **"Install app"** (should now appear/work correctly with valid PNG icons) or "Add to Home screen".
4. Open the freshly-installed icon once more while online, so the service worker has a chance to activate and precache.
5. Then test offline (airplane mode).

### Why this is low-risk
- Only touched `manifest.json` icon references, `index.html`'s icon link, and `sw.js`'s cache-name/precache list — no app logic changed.
- Bumping the cache name (`v1` → `v2`) means old/possibly-broken cached entries from the previous attempt are automatically cleared out by the existing `activate` handler (which deletes any cache not matching current names).

### Files touched
- `public/icon-192.png`, `public/icon-512.png`, `public/icon-512-maskable.png` — new
- `public/manifest.json` — PNG icons instead of SVG
- `index.html` — apple-touch-icon → PNG
- `public/sw.js` — precache app shell on install, cache version bump
- `CLAUDE.md` — this section

---

## 2026-08-09 — Fix: offline showed blank white screen (SW not controlling first load)

### Root cause
After the PNG-icon fix, offline went from "site not reachable" to a blank white screen — progress, but still broken. Reason: the page that triggers service worker **installation** is not yet **controlled** by that service worker (per spec, control only starts on the *next* navigation after activation). So that first load's own JS/CSS requests bypass the SW's fetch handler entirely and never get cached — only the precached `index.html` shell ends up in cache. Offline, you get the empty `<div id="root">` shell with no app JS behind it → blank page.

### Fix
- `src/main.jsx` — after registering the SW, if the page isn't controlled yet, listen for `controllerchange` and do a single automatic `window.location.reload()` once the new SW takes control (guarded by a `sessionStorage` flag so it only happens once per session, not a reload loop). This makes the *next* load happen under the SW's control, so its JS/CSS get captured by the fetch handler's cache-on-success logic — no manual double-open needed from Tonda.
- `public/sw.js` — offline navigation fallback now also tries matching `/` if `/index.html` isn't found (previously only tried `/index.html`); bumped `SHELL_CACHE` to `v3` so the incomplete `v2` cache from before this fix gets cleared automatically via the existing `activate` cleanup.

### What Tonda needs to do
Just open canvault.vercel.app (or the installed icon) once more while online — it'll auto-reload itself in the background this time (one extra reload, easy to miss), and after that offline should show the real app instead of a blank page.

### Why this is low-risk
- `main.jsx` change only adds a conditional one-time reload gated on "not yet controlled by SW" — has zero effect on already-working, already-controlled sessions.
- `sw.js` change only adds a second fallback cache key to try; doesn't change any existing caching strategy.
- Validated both files with esbuild; verified byte-for-byte match on GitHub after push.

### Files touched
- `src/main.jsx` — auto-reload-once-on-first-control logic
- `public/sw.js` — broader offline nav fallback, cache bumped to v3
- `CLAUDE.md` — this section

---

## 2026-08-09 — Fix: found actual bug in reload-once logic + sw.js caching gotcha

### Root cause of continued blank screen
The previous fix's reload-once logic was gated behind `if (!navigator.serviceWorker.controller)` — but Tonda already had an earlier (broken, pre-PNG-icon) service worker installed and controlling the page from the very first attempt. That meant `navigator.serviceWorker.controller` was already truthy on every subsequent visit, so the guard evaluated false and the `controllerchange` listener never got attached — the reload-once fix silently never ran for him specifically, even though it would have worked correctly for a genuinely fresh install.

### Fix
- `src/main.jsx` — removed the `if (!navigator.serviceWorker.controller)` guard entirely. Now **always** listens for `controllerchange` after registering (still guarded by the `sessionStorage` flag so it only reloads once per session). This correctly handles both a brand-new install AND an update replacing an old/broken SW version — both cases fire `controllerchange` when the new SW's `clients.claim()` takes over.
- `vercel.json` — added explicit `Cache-Control: public, max-age=0, must-revalidate` headers for `/sw.js` and `/manifest.json`. Without this, `/sw.js` can get cached (by the browser or Vercel's CDN) for longer than intended, meaning updated service worker code might not actually reach the device promptly — a well-known Vercel + service worker gotcha. Also added `Service-Worker-Allowed: /` for clarity on scope.

### Why this is low-risk
- `main.jsx`: removing the guard only widens *when* the one-time reload listener attaches; the sessionStorage dedupe still fully prevents reload loops.
- `vercel.json`: purely additive `headers` block; existing `rewrites` behavior (SPA fallback, `/api/*` passthrough) is untouched.
- Validated `main.jsx` (esbuild) and `vercel.json` (JSON parse) before pushing; verified byte-for-byte match after push.

### Files touched
- `src/main.jsx` — removed incorrect controller-check guard
- `vercel.json` — cache headers for `/sw.js`, `/manifest.json`
- `CLAUDE.md` — this section

---

## 2026-08-09 — Diagnostic overlay for offline blank-screen debugging

### Context
Tonda sent `chrome://serviceworker-internals` screenshots showing the CanVault service worker (Registration ID 520, script `sw.js`, Version ID 1077) as `ACTIVATED` / `RUNNING` with a working `NOT_SKIPPABLE` fetch handler — so the SW registration itself is healthy. That rules out the "stuck on old broken SW" theory and means the blank screen is failing somewhere *after* that (bundle not in cache, a runtime JS error, etc.), which isn't visible without a real browser console — and Tonda doesn't have easy USB-debugging access from the phone alone.

### Fix: self-diagnosing blank screen
- `index.html` — added a plain inline `<script>` (no `type="module"`, no dependency on the built React bundle) that:
  - Waits 3s after `load`, then checks if `#root` has any children (i.e. did React actually mount?).
  - If not, renders a plain-JS diagnostic panel directly into the page showing: `navigator.onLine`, whether a service worker controller is present, whether the Cache API is available, the list of cache names, and entry counts (+ a few example cached paths) per cache.
  - This works even when the React bundle itself fails to load offline, since it never depends on `/src/main.jsx` or any bundled code — pure vanilla JS inline in the HTML that's already known to load fine offline (per earlier fix).
  - Does nothing (no-op) if the app mounts normally — purely a fallback, zero effect on normal operation.

### Why this is low-risk
- Only touches `index.html`; doesn't change `sw.js`, `main.jsx`, or any app logic.
- Guarded so it only ever renders if `#root` is still empty 3s after load — can't interfere with a working app.
- Validated the inline script with esbuild before pushing; verified byte-for-byte match on GitHub after push.

### Next step
Waiting on Tonda to reproduce the blank offline screen again — this time it should show actual diagnostic text (cache names + entry counts) instead of nothing, which will pinpoint whether the shell cache is empty, missing the JS bundle specifically, or something else entirely.

### Files touched
- `index.html` — diagnostic overlay script
- `CLAUDE.md` — this section

---

## 2026-08-09 — ROOT CAUSE FOUND & FIXED: offline blank screen (206 Partial Content)

### The actual bug
Tonda's diagnostic overlay (added in the previous session) showed the real picture: online, the app loads and works completely normally. Offline, `canvault-shell-v3` had exactly the 5 install-time precached files and *nothing else* — the actual built JS/CSS bundle had never been cached, despite loading successfully every time online.

**Root cause:** `res.ok` is `true` for `206 Partial Content` responses, not just `200`. Some of Vercel's responses for the JS bundle come back as 206 (partial content, e.g. due to range requests). The Cache API's `cache.put()` **throws a `TypeError` if given a 206 response** — this is a documented Cache API restriction (whole responses only). Our fetch handler's caching call was fire-and-forget (`caches.open(...).then(cache => cache.put(...))`, not awaited, no `.catch`), so this failure was completely silent: the actual network response still got returned to the page fine (app works online), but the cache write threw and quietly failed every single time for the bundle — meaning nothing beyond the install-time precache list ever made it into `canvault-shell-v3`. Offline, the app shell (empty `#root`) loaded from cache, but the JS that mounts the React app was never available, hence the blank/diagnostic screen.

### Fix
- `public/sw.js`:
  - Changed both cache-write conditions from `res.ok` to `res.status === 200` (excludes 206 and any other non-200-but-"ok" status) in the image branch and the shell branch.
  - Added `.catch(() => {})` on both `cache.put(...)` calls so any *other* future edge case (e.g. a `Vary: *` header, which also makes `cache.put()` throw) fails silently instead of producing an unhandled rejection — but no longer silently *drops* normal 200 responses, since those are the common case and will now cache correctly.
  - Bumped `SHELL_CACHE` to `v4` and `IMAGE_CACHE` to `v2` so old incomplete caches are cleared via the existing `activate` cleanup, and the fixed logic gets a clean slate to populate correctly.

### Why this is low-risk
- Purely a stricter condition on an already-existing, already-intended cache-write path (200 vs "ok") — no new logic, no behavior change for the network response itself (still always returned to the page regardless of caching outcome).
- Validated with esbuild before push; verified byte-for-byte match on GitHub after.

### Verification needed
Ask Tonda to: reload once online (repopulates the now-fixed shell cache with the real JS/CSS bundle), then go offline and reload again — this should be the actual fix, assuming 206 responses were indeed the cause. If still broken, the diagnostic overlay (`index.html`) will again show exactly what's missing from the cache, since `canvault-shell-v4` entry count should now be well beyond 5 if the fix worked.

### Files touched
- `public/sw.js` — cache only status===200, `.catch` on cache writes, cache version bump
- `CLAUDE.md` — this section

---

## 2026-08-09 — Still broken after 200-status fix: added persistent SW request log

### Context
The 206-Partial-Content fix (previous section) did NOT resolve the issue. Confirmed via a completely fresh Incognito session (no possible leftover state): `canvault-shell-v4` still only has the 5 install-time precached entries, even after a confirmed SW-controlled load that works fine online. So the shell branch's runtime caching is failing for some *other* reason — status isn't the (only) issue.

Since there's no console access on the device, guessing further isn't productive. Instead:

### Added: persistent, inspectable request log
- `public/sw.js` — new `logEvent()` helper writes every shell-branch fetch outcome (url, status, whether it got cached, or the exact error/reason it didn't) into a dedicated `canvault-debug-log` cache entry (`"log"`, JSON array, capped at last 60 entries). This survives independently of whether the app itself loads.
- `index.html` — diagnostic overlay rewritten:
  - Still auto-triggers if `#root` is empty 3s after load (unchanged behavior).
  - **New:** visiting `https://canvault.vercel.app/?debug=1` now shows the same diagnostic panel (cache names/counts + full sw.js request log) as a fixed bottom overlay **even when the app loads and works fine** — doesn't block or hide the running app, just overlays diagnostic info at the bottom. This lets us inspect exactly what the service worker did/attempted during a normal online load, without needing devtools.

### Next step
Ask Tonda to visit `canvault.vercel.app/?debug=1` once online (after the app's had a chance to load normally), screenshot the "sw request log" section at the bottom of the diagnostic panel. Each log line will show either `"cached":true` or a `"reason"`/`"err"` field explaining exactly why a given URL wasn't cached — this should finally reveal the real mechanism (e.g. still-206 responses somehow, a thrown exception, requests never reaching the fetch handler at all — which would show as those URLs being completely absent from the log — or something else).

### Files touched
- `public/sw.js` — `logEvent()`, log written on every shell-branch outcome, `canvault-debug-log` cache excluded from version cleanup
- `index.html` — `?debug=1` manual trigger, reads and displays the sw.js request log
- `CLAUDE.md` — this section

---

## 2026-08-09 — ACTUAL ROOT CAUSE CONFIRMED & FIXED: response clone() race

### The real bug (finally confirmed via the sw.js request log)
Tonda's `?debug=1` screenshot showed the exact error on every single asset (`/`, the JS bundle, `manifest.json`, font files — all of them):
```
TypeError: Failed to execute 'clone' on 'Response': Response body is already used
```

**Cause:** in the shell branch's fetch handler, `res.clone()` was being called *inside* the async `caches.open(SHELL_CACHE).then(cache => cache.put(req, res.clone()))` chain — but `caches.open()` itself is asynchronous. Meanwhile, `return res` (handing the original, unc­loned response back to `event.respondWith`) happened synchronously, immediately. The browser then started reading/streaming that response's body to actually serve the page **before** the delayed `caches.open().then(...)` callback got around to calling `res.clone()`. Once a response body starts being consumed, `clone()` throws — every time, for every request, 100% reproducible. This is exactly why *nothing* beyond the install-time precache (which uses `cache.addAll()` directly, not subject to this race) ever made it into `canvault-shell-v4`, despite the app always working fine online.

### Fix
- `public/sw.js` — `res.clone()` is now called **synchronously**, the instant the response is received in `.then((res) => {...})`, stored in a local `resClone` variable, before any async step (`caches.open(...)`) begins. The async cache-write chain now uses `resClone` instead of calling `.clone()` late.
- Bumped `SHELL_CACHE` to `v5` for a clean re-populate now that writes will actually succeed.
- The image-cache branch was already correct (it awaits `fetch()` then clones immediately, synchronously, before `return res` — no race there), left unchanged.

### Why this is confidently the fix
Every single logged failure — 11/11 entries across 3 different page loads — showed this exact "body already used" error and nothing else. Diagnostic tooling (the `?debug=1` overlay + persistent sw.js request log) added over the last few iterations made this fully observable instead of guesswork.

### Verification needed
Ask Tonda to load `canvault.vercel.app/?debug=1` once online — the sw request log should now show `"cached":true` entries instead of clone errors, and `canvault-shell-v5` should contain far more than 5 entries (the actual JS bundle, CSS, fonts, etc.). Then test true offline load.

### Files touched
- `public/sw.js` — synchronous `res.clone()`, cache bumped to v5
- `CLAUDE.md` — this section

---

## 2026-08-09 — CONFIRMED FIXED: real request log shows caching working

### Confirmation
Tonda's `?debug=1` screenshot confirms the clone-race fix worked: log entries from `06:49:17` onward show `"cached":true` for `/`, `/assets/index-DSRva4cM.js`, `/manifest.json`, and font files. `canvault-shell-v5` grew from 5 to 12 real entries. The app's actual JS bundle is now being cached successfully for the first time throughout this entire debugging arc.

### Small follow-up fix
- `public/sw.js` — the Google Fonts CSS request (`/css2?...`) was still being skipped (`status: 0`, reason `status-not-200`). That's because it's a cross-origin no-cors request, which always reports as an **opaque** response with `status: 0` — but opaque responses ARE legitimately cacheable via the Cache API (the browser can still re-serve them correctly even though JS can't read their contents). Changed the cache condition to `res.status === 200 || res.type === "opaque"` so this now gets cached too, ensuring fonts render correctly offline (previously: font *files* were caching fine, but the CSS telling the browser which font-face to use wasn't, which could cause fallback-font rendering offline).

### Status: offline support should now be genuinely working
Waiting on Tonda to confirm a real offline test now that the shell cache is actually populating correctly.

### Files touched
- `public/sw.js` — cache opaque responses too (Google Fonts CSS)
- `CLAUDE.md` — this section

---

## 2026-08-09 — Offline mode confirmed working; made it opt-in (default OFF)

### Confirmed working
Tonda confirmed offline mode works end-to-end now (after airplane-mode-with-wifi-still-on confusion was cleared up) — just takes a moment to load from cache. The clone-race fix from the previous session was the real, final fix.

### Made opt-in
Since other people use CanVault too, Tonda asked to make offline mode default-off so it doesn't quietly use storage on everyone else's devices.

- `src/offlineDb.js`:
  - `isOfflineEnabled()` / `setOfflineEnabled(bool)` — reads/writes a `cv_offline_enabled` localStorage flag (`"1"`/anything else = off). Defaults to **off** for anyone who hasn't explicitly turned it on.
  - `setupOffline()` — registers the service worker + the reload-once-on-first-control logic (previously inline in `main.jsx`). Only called when the flag is on.
  - `teardownOffline()` — unregisters all service worker registrations, deletes every `canvault-*` Cache Storage entry, and deletes the whole `canvault-offline` IndexedDB database. Called whenever the flag is off, so turning it off actually frees the storage instead of just hiding the UI.
  - `cachedFetch()` now short-circuits to a plain `fetchFn()` (no IndexedDB read/write at all) when offline mode is disabled — zero storage footprint for anyone who hasn't opted in.
- `src/main.jsx` — on load, calls `setupOffline()` if enabled, otherwise `teardownOffline()` (so even leftover state from before the toggle existed gets cleaned up automatically for everyone who hasn't turned it on).
- `src/App.jsx`:
  - New `OfflineSettings` component: a toggle switch ("OFFLINE MODE" / "REŽIM OFFLINE") in the mobile menu, above where `SyncStatus` used to render directly. Toggling calls `setupOffline()`/`teardownOffline()`, flips the localStorage flag, and reloads the page after a short delay so the new state takes full effect.
  - `SyncStatus` (last-synced + Sync Now button) now only renders *inside* `OfflineSettings` when the toggle is on — doesn't make sense to show sync status for a feature that's off.
  - `OfflineBadge` now also checks `isOfflineEnabled()` and renders nothing if it's off — no point telling someone "showing saved data" when there isn't any.

### Why this is low-risk
- Purely a gating condition around already-existing, already-tested logic — no new caching/service-worker behavior introduced.
- Validated `App.jsx` (babel + esbuild), `main.jsx`, `offlineDb.js` (esbuild) before pushing; verified byte-for-byte match after push.

### Current default state
Fresh visitors (and anyone who never opts in) get **zero** service worker registration, zero Cache Storage usage, zero IndexedDB usage — full previous (pre-offline-work) app behavior. Offline mode is fully functional but must be explicitly turned on via the menu toggle.

### Files touched
- `src/offlineDb.js` — opt-in flag + setup/teardown helpers, `cachedFetch` gated
- `src/main.jsx` — conditional setup/teardown on load
- `src/App.jsx` — `OfflineSettings` toggle component, `OfflineBadge` gated
- `CLAUDE.md` — this section


## 2026-08-10 — Fixed app icons (can too small)

**Issue:** All three PWA icons (`icon-192.png`, `icon-512.png`, `icon-512-maskable.png`) rendered the can graphic far too small relative to the canvas — lots of dead background space, can only ~15-20% of icon width. Confirmed visually via user screenshot of installed home screen icon.

**Fix:** Regenerated all three icons from scratch with PIL (no SVG converter available in sandbox — drew the cylinder can shape directly: body rect + top/bottom ellipses + highlight stripe, matching `public/can.svg` styling).
- `icon-192.png` / `icon-512.png` (purpose "any"): dark rounded-square backdrop, can body now ~50% of canvas height.
- `icon-512-maskable.png` (purpose "maskable"): full-bleed dark background (`#1a0a0a`), can sized to sit safely within Android's circular safe-zone crop — verified by simulating a circle mask crop locally before pushing.

Pushed via GitHub Contents API, verified via `api.github.com` (not raw CDN) after push. Script used: `make_icons.py` (not committed to repo, lives in session sandbox only — recreate if icon needs further tweaking).

### Files touched
- `public/icon-192.png`
- `public/icon-512.png`
- `public/icon-512-maskable.png`
- `CLAUDE.md` — this section


## 2026-08-10 — Icon fix, take 2: render from actual can.svg (not hand-redrawn)

User correctly pushed back on the first icon fix — I'd hand-redrawn the can shape in PIL instead of using the existing `public/can.svg`. Installed `cairosvg` (pip, network allows pypi.org) and re-rendered all three icons directly from `can.svg` for exact fidelity to the app's real can graphic.

- `icon-192.png` / `icon-512.png`: can.svg rendered at ~86% of canvas on a dark rounded-square backdrop (`#1a0a0a`).
- `icon-512-maskable.png`: can.svg rendered at ~62% of canvas, full-bleed dark background, verified to survive a simulated circular crop with margin to spare.

**New learning:** `cairosvg` is installable via pip in the sandbox (pypi.org/files.pythonhosted.org are on the allowed network list) — use it going forward instead of hand-redrawing shapes when a source SVG already exists.

### Files touched
- `public/icon-192.png`
- `public/icon-512.png`
- `public/icon-512-maskable.png`
- `CLAUDE.md` — this section

## 2026-08-11 — Debug screen access from Stats admin menu

Added a button (admin-only, in Stats page, next to Export/Migration/Orphan Cleanup tools) that opens the existing `index.html` diagnostic overlay on demand instead of relying on it auto-triggering after 3s when `#root` is empty.

- Button sets `?debug=1` on the current URL via `URL`/`searchParams` and does a full `window.location.href` navigation (not client-side router) so the vanilla-JS IIFE in `index.html` re-runs on load and picks up `location.search.indexOf("debug=1")`, calling `gatherAndRender({ force: true })`.
- No changes needed to `index.html` itself — the `?debug=1` trigger already existed, just wasn't reachable from the UI.
- Added `debugBtn` locale string (CZ: "🐛 ZOBRAZIT DEBUG OBRAZOVKU", EN: "🐛 OPEN DEBUG SCREEN") to both `L` objects.
- Validated with `@babel/parser` + `esbuild` before push (both installed fresh this session via `npm install @babel/parser esbuild` — not present at session start).

### Files touched
- `src/App.jsx` — new debug button in `StatsPage` admin section + `debugBtn` locale strings (CZ/EN)
- `CLAUDE.md` — this section

## 2026-08-19 — Backup size + online/offline indicator in Offline Settings

When offline mode is on, `SyncStatus` (rendered inside `OfflineSettings`, in the Stats/Misc admin menu) now shows two extra pieces of info above the existing "SYNCED: Xm ago / SYNC NOW" row:

1. **Online/offline indicator** — a colored dot + label reading "ONLINE — LIVE VERSION" (green dot) or "OFFLINE — USING BACKUP" (red dot), CZ: "ONLINE — ŽIVÁ VERZE" / "OFFLINE — POUŽITA ZÁLOHA". Reuses the same `navigator.onLine` + `online`/`offline` window event pattern already used by `OfflineBadge`, tracked locally in `SyncStatus` state (not shared/lifted — kept isolated per existing pattern in this file).
2. **Backup size** — how much space the offline backup is using, via a new `getStorageUsage()` helper in `offlineDb.js` that wraps the `navigator.storage.estimate()` StorageManager API and returns `{ usage, quota }` in bytes (or `null` if unsupported, e.g. older Safari). Formatted with a new `formatBytes()` helper in `App.jsx` (B/KB/MB, `null` → "—" em dash, never shown as a misleading 0).

**Key learning:** `navigator.storage.estimate()` reports usage for the *whole origin*, not just our IndexedDB store — there's no browser API to isolate just the offline-cache portion. Since offline mode's service worker Cache Storage + IndexedDB dominate this app's storage footprint anyway, this is a reasonable proxy and is documented as such in the code comment. Storage is re-fetched on mount and again after a manual sync completes (`refreshStorage()` called from `handleSync`'s success path) so the number doesn't go stale after a sync changes what's cached.

Both indicator and size only render when offline mode is enabled (inside the existing `{enabled && <SyncStatus />}` block in `OfflineSettings`) — no new always-on UI, no change to `OfflineBadge` (the separate floating "offline, showing saved data" pill shown app-wide while offline).

Validated with `@babel/parser` + `esbuild` before push (already installed at `/home/claude/node_modules/` from a prior session).

### Files touched
- `src/offlineDb.js` — new `getStorageUsage()` export (StorageManager wrapper)
- `src/App.jsx` — `formatBytes()` helper; `SyncStatus` extended with `storageUsage` state, `refreshStorage()`, and the new indicator/size row in its JSX
- `CLAUDE.md` — this section

## 2026-08-26 — Perf: memoized tag/filter/sort derivations (CollectionPage + WishlistPage)

### Problem
Neither `useMemo` nor `useCallback` was used anywhere in `App.jsx` (128 `useState` calls, 0 memoization). `CollectionPage` and `WishlistPage` recomputed the full tag-narrowing → count → sort → group-by-role pipeline, plus the search/tag/country filter + `sortCans()` call, on **every render** — including renders triggered by unrelated state changes (e.g. typing in the tag search box, opening a modal). This will get worse as the collection grows.

### Fix
Wrapped the derived-data pipelines in `useMemo`, keyed on their actual inputs, in both pages:
- **Tag pipeline** (`allTagsRaw`, `tagCounts`, `allTags`, `brandTags`, `sizeTags`) — one `useMemo` per page, deps: `[cans/wishes, activeTags, tagRoles, customColors, tagSearch]` (CollectionPage also includes `tagSortMode`). Internal-only intermediates (`cansForTagOptions`/`wishesForTagOptions`, `allTagsSorted`, `sizeTagsAll`/`brandTagsAll`/`otherTagsAll`) stay local to the memo callback since nothing outside the block referenced them.
- **`allCountries`** — separate `useMemo` keyed on `[cans]` / `[wishes]` only, since it doesn't depend on filters.
- **Filter+sort pipeline** — CollectionPage: `{ pinnedCans, allFiltered }` memoized on `[cans, search, activeTags, activeCountry, pinned, sort, tagRoles]`. WishlistPage: `sorted` memoized on `[wishes, activeTags, activeCountry, pinnedWishes, sort, tagRoles]`. Confirmed via grep that no variable outside these blocks referenced the old intermediate names (`baseFiltered`, `filtered` standalone, `wishFiltered`) before removing them.

No logic changed — every expression is byte-identical to before, just relocated inside `useMemo(() => {...}, [deps])` wrappers. Output variable names (`allTagsRaw`, `tagCounts`, `allTags`, `brandTags`, `sizeTags`, `allCountries`, `allFiltered`, `pinnedCans`, `sorted`) are unchanged so no JSX below had to change.

### Validation
- `@babel/parser` (`sourceType: 'module', plugins: ['jsx']`) — parse OK
- `esbuild.transformSync` (`loader: 'jsx', jsx: 'automatic'`) — transform OK
- Verified push via `api.github.com` (base64-decoded remote content byte-for-byte matches local file, not just diffed via raw CDN which can serve stale cache)

### Files touched
- `src/App.jsx` — `useMemo` import added; `CollectionPage` and `WishlistPage` derived-data blocks wrapped in `useMemo`
- `CLAUDE.md` — this section

### Next candidates (not yet done, flagged for a future session)
- `CollectionPage`/`WishlistPage` are ~90% duplicate implementations (filter/sort/tag/grid logic, `GridCard`/`WishGridCard`, `TileCard`/`WishTileCard`, `DetailModal`/`WishDetailModal`) — worth consolidating into one generic component to eliminate the "fixed it in Collection, forgot Wishlist" bug class.
- `getCanColor()`/`colorSortKey()` still recompute client-side per card render instead of reading the persisted `avg_color` DB column where available.
- `OfflineBadge` and `SyncStatus` each independently listen for `online`/`offline` events — could share one `useOnlineStatus()` hook.
- Single 4,000-line `App.jsx` file — splitting into `components/`/`modals/`/`pages/` would make future edits faster and lower-risk.

## 2026-08-26 — De-dupe: shared tag/country filter logic + UI (CollectionPage + WishlistPage)

### Problem
`CollectionPage` and `WishlistPage` each had their own independent copy of:
1. The tag-narrowing → count → sort → group-by-role (Brand/Size/Other) derivation pipeline.
2. The tag-filter-panel JSX (search box, optional sort toggle, Brand/Size/Other pill groups).
3. The country-filter-panel JSX (pill row with per-country counts + flags).

This is exactly the "fixed it in Collection, forgot Wishlist" risk flagged in an earlier session — any tweak to tag grouping or filter UI had to be hand-mirrored across two ~300-line page components, and the two had already silently drifted (see below).

### Fix — extracted three shared pieces (placed right before `GRID_MODES` in `App.jsx`)
- **`useTagFilterPipeline(items, { activeTags, tagRoles, customColors, tagSearch, tagSortMode })`** — a shared hook wrapping the full derivation in one `useMemo`. Returns `{ allTagsRaw, tagCounts, allTags, brandTags, sizeTags }`. Takes `items` generically (works for both `cans` and `wishes` since both only need `.tags`).
- **`<TagFilterPanel>`** — the tag search box + Brand/Size/Other pill groups. The A→Z/# sort-mode toggle button only renders `if (setTagSortMode)` is passed, so CollectionPage gets it and WishlistPage (which has no sort-mode UI) doesn't — same visual behavior as before for both pages.
- **`<CountryFilterPanel>`** — the country pill row, taking `items` generically to compute per-country counts.

Both `CollectionPage` and `WishlistPage` now just call the hook and render the two shared components with their own state wired in — no logic duplicated.

### Drift found and fixed along the way
Collection's `allTagsRaw` was never alphabetically sorted; Wishlist's was (`.sort()` at the end). The shared hook now always sorts (matching Wishlist's original behavior). **Only user-visible effect:** the tag suggestion order in the Add/Edit modal's autocomplete for the Collection page is now alphabetical instead of insertion-order — filtering, counts, and all other behavior are unchanged. Also unified the country-pill gap (was 5px in Collection, 6px in Wishlist) to 6px — a sub-pixel-level visual tweak, not a functional change.

### Validation
- `@babel/parser` (`sourceType: 'module', plugins: ['jsx']`) — parse OK
- `esbuild.transformSync` (`loader: 'jsx', jsx: 'automatic'`) — transform OK
- Grepped for every old local variable name (`cansForTagOptions`, `wishesForTagOptions`, `allTagsSorted`, the inline tag-filter/country-filter JSX blocks) to confirm nothing outside the removed blocks still referenced them before deleting
- Verified push via `api.github.com` byte-for-byte match (not raw CDN)
- Net result: `App.jsx` went from 4018 → 3979 lines even after adding ~120 lines of shared code, since each shared piece replaced two near-duplicate copies

### Deliberately NOT merged this round (flagged, not done)
- `GridCard`/`WishGridCard` and `TileCard`/`WishTileCard` — looked similar at a glance but have real visual differences (WANT badge, grayscale filter on wishlist images, different pin-button styling, tile note line) that would require several `kind === "wish" ? ... : ...` branches to merge safely. Given "don't break anything," judged this as more risk than the earlier filter-panel dedup for comparatively less payoff — left as-is.
- `DetailModal`/`WishDetailModal` — same reasoning (different action sets: duplicate vs. mark-found).
- Full `CollectionPage`/`WishlistPage` merge into one generic component — the two pages have enough real behavioral differences (search bar, bulk-admin toolbar, deep-link-by-id, sample data, "mark found → creates a can" flow) that a full merge would need a sprawling conditional structure. Shared what was truly identical (filter pipeline + panels) instead of forcing a bigger merge.

### Files touched
- `src/App.jsx` — added `useTagFilterPipeline`, `TagFilterPanel`, `CountryFilterPanel`; `CollectionPage` and `WishlistPage` updated to use them
- `CLAUDE.md` — this section

## 2026-08-26 — De-dupe: shared useOnlineStatus hook (SyncStatus + OfflineBadge)

### Problem
`SyncStatus` and `OfflineBadge` each independently tracked `navigator.onLine` with their own `useState` + `online`/`offline` window listener pair — identical logic duplicated across two components.

### Fix
Extracted `useOnlineStatus()` — a small shared hook (state + effect, same logic as before) placed right after `formatBytes()`. Both components now just call `const online = useOnlineStatus();` instead of maintaining their own listener. `SyncStatus`'s other `useEffect` (loading last-sync-time + storage usage on mount) is unchanged, just no longer also wires up the listener.

### Validation
- `@babel/parser` + `esbuild` — both OK
- Verified push via `api.github.com` byte-for-byte match

### Files touched
- `src/App.jsx` — new `useOnlineStatus()` hook; `SyncStatus` and `OfflineBadge` updated to use it
- `CLAUDE.md` — this section

### Remaining flagged items (not yet done)
- `GridCard`/`WishGridCard`, `TileCard`/`WishTileCard`, `DetailModal`/`WishDetailModal` — real visual/behavioral differences, judged not worth merging (see 2026-08-26 filter-panel de-dup entry above for reasoning).
- Single 4,000-line `App.jsx` — could still be split into `components/`/`modals/`/`pages/` files for easier future editing.


## 2026-08-26 — Smarter average-color detection

`computeAvgColor()` in `src/App.jsx` previously used a flat mean of all non-white,
non-transparent sampled pixels. This looked bad on multi-color cans (e.g. a
red-and-blue label averaging into a muddy brown/purple that matched neither
actual color on the can).

Replaced with a dominant-color histogram approach:
- Pixels are bucketed into a coarse RGB histogram (bucket size 24/channel,
  ~11 buckets per channel) after the existing white-border and transparency
  filtering.
- Each bucket tracks a pixel count plus the sum of the *actual* (unquantized)
  r/g/b values that landed in it, so the result isn't snapped to a bucket
  boundary.
- The top 3 buckets by pixel count are blended using a super-linear
  `count^2` weight, so the visually dominant color clearly wins while still
  smoothing across near-tied buckets (avoids jumpy results between very
  similar photos).
- Same function signature/return type (`"#rrggbb"` or `null`), same call
  sites (upload flow, edit flow, `RecomputeColorsModal` backfill) — no schema
  or caller changes needed. Existing `avg_color` values in Supabase are stale
  relative to the new algorithm; re-run the "Recompute colors" backfill tool
  (Stats/Misc admin panel) to update existing cans if a consistent look
  across the whole collection is wanted.


## 2026-08-26 (2) — "Recompute all" option for color backfill

`RecomputeColorsModal` only ever targeted cans/wishlist items *missing*
`avgColor`, so after the dominant-color algorithm change above there was no
way to refresh colors already stored for existing items — the modal just
reported everything as done.

Added a checkbox ("Recompute all, including cans that already have a color")
that switches the target list from "missing only" to "every can/wishlist item
with an image", overwriting existing `avgColor` values. Default stays
"missing only" so normal day-to-day use (new cans without a color yet) is
unchanged; the force option is opt-in for cases like this where the
underlying algorithm changed and old stored values are stale.


## 2026-08-27 — Fixed grid scale buttons (grid5→grid4, fixed columns, tighter gaps)

Bug: the grid zoom control had 4 modes (`grid5`, `grid3`, `grid2`, `tile`)
where `grid3` and `grid2` used `repeat(auto-fill, minmax(Npx, 1fr))`. On
narrow phone screens both auto-fill widths resolved to the same 2-column
layout, so two of the four scale buttons looked/behaved identically —
reported by Tonda from screenshots on a phone.

Fix: `GRID_MODES` is now `["grid4", "grid3", "grid2", "tile"]` and
`gridColumnsFor()` uses **fixed** column counts instead of auto-fill:
- `grid4` → `repeat(4, 1fr)`
- `grid3` → `repeat(3, 1fr)`
- `grid2` → `repeat(2, 1fr)`
- `tile`  → existing list/tile layout (1 per row), unchanged

This guarantees each zoom level is visually distinct at any screen width —
the four modes now literally mean 4/3/2/1 cards per row. Renamed `grid5` →
`grid4` throughout (`GRID_MODES`, `gridColumnsFor`, `iconFor`, `hideLabel`
checks, gap logic, comments) since the mode is a true fixed-4 grid now, not
an auto-fill floor of ~110px that happened to average ~5 across.

Also tightened the gap between cards: `gap: viewMode === "grid4" ? 2 :
viewMode === "grid3" ? 3 : 4` (was a flat 3/5 split). Ctrl/Cmd+scroll zoom
behavior, default mode (`grid3`), and URL param persistence (`?view=`) are
unchanged — `grid5` is no longer a valid stored value but old links/localStorage
containing `view=grid5` will simply fail the mode check and fall through to
whatever the component's default is (`grid3`), so no migration needed.

Files touched: `src/App.jsx` only (`GRID_MODES`, `gridColumnsFor`, `iconFor`,
the two `viewMode === "grid5"` gap/hideLabel call sites, and one stale
comment). Validated with `@babel/parser` + `esbuild` before push, verified
live via the GitHub Contents API (not the `raw.githubusercontent.com` CDN,
which can lag).

## 2026-08-27 — Brand tags section now expandable/collapsible

- The **Brand** tags group in `TagFilterPanel` now uses the same `CollapsibleOtherTags` component that the **Other** tags group already used, instead of rendering a flat `flexWrap` list of all brand pills.
- Effect: once a collection has many brand tags, the Brand row collapses to a preview (6 tags) with a "▼ +N more" toggle, matching the Other section's UX — keeps the filter panel compact on mobile for large collections with lots of brands.
- `CollapsibleOtherTags` was already generic (takes `tags`, `label`, etc.) — no new component needed, just reused it for `brandTags` in `TagFilterPanel` (in `src/App.jsx`). Updated the component's doc comment since it's no longer "Other"-specific.
- No behavior change to collapse threshold (`collapseAt = 8`, `previewCount = 6` defaults apply to Brand too now).

## 2026-08-27 — Fixed bar misalignment in BRANDS/TOP TAGS stats panels

- Bug: in the Stats page BRANDS and TOP TAGS panels, each row is a flex container (`display:flex`) with a label div (`flex:1`) and a bar div (`flex:2`). Rows with long/hyphenated single-word labels (e.g. "san-pellegrino", "red-bull", "coca-cola", "#energy-drink") wrapped to two lines visually, but the label flex item's default `min-width: auto` let its min-content width exceed its intended 1-share of the row, which pushed/shrank the bar div next to it — bars ended up starting at different x-offsets and different widths row-to-row instead of lining up.
- Fix: added `minWidth: 0` to both the label div and the bar-track div in each row (BRANDS panel + TOP TAGS panel in `src/App.jsx`, inside the Stats/admin page). This is the standard flexbox fix — without it, flex items with `flex-basis` effectively forced to 0 (via `flex: N` shorthand) can still be inflated by unbreakable content min-content size.
- Bars and count numbers now line up consistently regardless of label text length/wrapping.


## 2026-08-27 (2) — Made the grid fix mobile-only, restored desktop auto-fill

The previous grid-scale fix (fixed `repeat(4,1fr)` / `repeat(3,1fr)` columns)
solved the mobile bug but also flattened desktop behavior — on a wide
monitor, `grid4`/`grid3` used to fill the whole row with many more columns
than their base count via `auto-fill, minmax(...)`, and the fixed-column
change made desktop always show exactly 4 or 3 cards no matter how wide the
window was. Tonda flagged this from a desktop screenshot showing only 4
items stretched across a 1080p monitor.

Fix: added a `useIsMobile()` hook (`window.matchMedia('(max-width: 640px)')`,
listens for changes) and made `gridColumnsFor(viewMode, isMobile)` branch:
- **Mobile** (`isMobile` true): fixed columns, same as the previous fix —
  `grid4` → `repeat(4, 1fr)`, `grid3` → `repeat(3, 1fr)`, so the zoom levels
  stay visually distinct on phones.
- **Desktop** (`isMobile` false): back to the original auto-fill behavior —
  `grid4` → `repeat(auto-fill, minmax(110px, 1fr))`, `grid3` →
  `repeat(auto-fill, minmax(170px, 1fr))`, so wide screens naturally show
  more columns than the base count instead of a few oversized cards.
- `grid2` stays a fixed 2 columns on both mobile and desktop, unchanged
  (it's meant to be a deliberate "zoomed in" close-up view either way).

`isMobile` is read once per render from `useState` initialized via
`window.innerWidth`, then kept in sync via a `matchMedia` change listener
(handles resizing/rotating without a reload). Wired into both the main
collection grid and the wishlist grid (each has its own `viewMode` state, so
each got its own `isMobile = useIsMobile()` call).

Files touched: `src/App.jsx` only (new `useIsMobile` hook, `gridColumnsFor`
signature, both `gridTemplateColumns` call sites, both `viewMode` state
blocks). Validated with `@babel/parser` + `esbuild`, verified live via the
GitHub Contents API.

## 2026-08-28 — Color detection: prefer saturated colors over black/gray

Fixed a dominant-color bug where a vivid can (e.g. orange) with black
lettering/trim was landing in the grayscale bucket instead of being grouped
with its actual hue. The histogram in `computeAvgColor` previously ranked
buckets purely by raw pixel count, so common achromatic pixels (black text,
shadows, metallic highlights) could out-vote a smaller-but-vivid color
bucket.

Now each bucket's selection/blend score is boosted by its saturation
(`chromaBoost = 1 + 3 * sat`, where `sat = (max-min)/max` of the bucket's
avg r/g/b), so a saturated bucket can win over a larger achromatic one. Top-N
bucket selection is now based on this boosted score (previously just raw
count), and the super-linear (squared) blending weight is applied to the
boosted score instead of raw count. Genuinely grayscale cans are unaffected,
since every bucket there has a similarly low boost and the highest-count one
still wins.

Files touched: `src/App.jsx` only (`computeAvgColor`'s bucket-ranking logic).
Validated with `@babel/parser` + `esbuild`, verified live via the GitHub
Contents API.

## 2026-08-28 — Revert color-detection saturation boost

The saturation-boost change above made things worse in practice (reported as
cans getting *more* miscategorized, not less), so it's been reverted.
`computeAvgColor` is back to the original linear/count-based bucket ranking:
top-N buckets chosen by raw pixel count, blended with count^2 weighting. No
saturation/chroma weighting is applied.

The underlying complaint (a colorful can landing in the wrong
grayscale/color-group during sort) is still open — needs a different
approach than a global saturation boost, which had too broad an effect
across the collection's photos. Next attempt should be tested against a
sample of real problem photos before shipping, not reasoned from a single
example.

Files touched: `src/App.jsx` only (`computeAvgColor`, reverted to prior
version). Validated with `@babel/parser` + `esbuild`, verified live via the
GitHub Contents API (SHA matches pre-change version exactly).

## 2026-08-28 — Show detected color as a frame in tile (1-per-row) view

`can.avgColor` (computed by `computeAvgColor` at upload time) was previously
only used internally for the "sort by color" feature — never actually shown
anywhere in the UI. Added it as a visible frame: in `TileCard` (the tile /
1-per-row view), the thumbnail box now has `background: can.avgColor` with a
few px of padding around the image, so the detected dominant color shows as
a colored border/frame around each can's photo. Falls back to transparent
if a can has no `avgColor` yet (older cans not backfilled).

Grid views (grid2/grid3/grid4) were left unchanged — this was scoped to the
tile view only, per request.

Files touched: `src/App.jsx` only (`TileCard`'s thumbnail wrapper div).
Validated with `@babel/parser` + `esbuild`, verified live via the GitHub
Contents API.

## 2026-08-28 — avgColor: switched tile-view frame to an underglow

Follow-up to the tile-view color display above: the solid padded-frame
treatment was replaced with a soft glow instead. `TileCard`'s thumbnail box
now has an absolutely-positioned circular div behind the image, filled with
`can.avgColor`, blurred (`filter: blur(9px)`) and at 0.6 opacity — reads as
a colored underglow radiating from behind the can rather than a hard-edged
border. The image itself sits in a `position: relative, zIndex: 1` layer on
top so it stays crisp. No glow renders if a can has no `avgColor` yet.

Files touched: `src/App.jsx` only (`TileCard`'s thumbnail wrapper div).
Validated with `@babel/parser` + `esbuild`, verified live via the GitHub
Contents API.

## 2026-08-31 — Guided tutorial overlay (spotlight style, no arrows)

Implemented the `TutorialOverlay` component that was previously left
mid-implementation (only the `createPortal` import had landed). Built as a
self-contained, low-friction first-run tour, modeled after a T. Rowe Price
app screenshot the user shared but intentionally *less obstructive*: no
arrow graphics, no full-screen illustration overlay.

**How it works:**
- Dims the background (`rgba(20,8,8,0.42)`) and cuts a soft rounded
  "spotlight" around the real target element using a giant `box-shadow`
  trick (`0 0 0 9999px rgba(...)`) rather than an SVG mask — the target
  itself is left untouched/interactive-looking, just visually framed with a
  thin red border.
- A small (250px) tooltip card is placed beside the spotlighted element
  (above or below depending on available viewport space), never on top of
  it. Card shows step count, a short title + one-line description, and
  Skip / Back / Next(Done) controls.
- Rendered via `createPortal` to `document.body` so it always sits above
  page content regardless of stacking context, at `zIndex: 10000`.
- Steps target real elements via `data-tut="..."` attributes added directly
  to existing UI: header hamburger menu (`nav-menu`), Czech flag toggle
  (`cz-toggle`), search box (`search`), tag filter panel wrapper
  (`tag-filter`), sort/view bar wrapper (`sort-bar`), and the first can
  card in both grid and tile view (`can-card`, via a new `tut` boolean prop
  on `GridCard`/`TileCard` that's only `true` for `i === 0`).
- If a step's target isn't in the DOM yet (data still loading, or an
  admin-only control being shown to a signed-out guest), `measure()`
  retries every 350ms up to 5 times, then falls back to a plain centered
  card with no spotlight — the tour never crashes or gets stuck, it just
  loses the highlight for that one step.
- Some steps have `onEnter`/`onExit` callbacks — e.g. the nav-menu step
  calls `setMenuOpen(true)` so the mobile menu is actually open while it's
  being explained, and closes it again on exit.

**Triggering:** auto-launches once, 1.2s after landing on `/` (Collection
page), gated by a `cv_tutorial_seen` localStorage flag set on close
(Skip or Done both count — so it never nags again). Also permanently
reachable via a new "❓ HOW IT WORKS" row in the mobile hamburger menu,
which works from any page and any admin state.

Text is bilingual (EN/CZ) inline via the existing `cz` boolean rather than
routed through the `L` object, to keep the diff scoped — steps are defined
as a `useMemo(() => [...], [cz])` array inside `App()`.

Files touched: `src/App.jsx` only — new `TutorialOverlay` component, new
`createPortal` import, `showTutorial`/`tutorialSteps`/`closeTutorial` in
`App()`, `data-tut` attributes on header buttons + `CollectionPage`
search/tag-filter/sort-bar wrappers, new `tut` prop on `GridCard`/
`TileCard`. Validated with `@babel/parser` + `esbuild`, verified live via
the GitHub Contents API.

**Not yet done:** the tour only covers the Collection page. Wishlist, Can
Wall, and Stats pages have no `data-tut` anchors yet, so triggering "How it
works" from those pages will show the Collection-scoped steps with
fallback (non-spotlighted) tooltips for anything Collection-specific.
Could add page-specific step sets later if wanted.

## 2026-08-31 (later) — Shrink "How it works" tour trigger

Made the tutorial-replay button in the mobile menu visually secondary
instead of matching the main nav buttons' size. Changed from a full-width
row (`display: flex, width: 100%, padding: 13px 16px, fontSize: 15`) to a
small auto-width pill (`display: inline-flex, padding: 5px 11px, fontSize:
10, borderRadius: 999, opacity: 0.85, 1px border instead of 2px`). Icon
shrunk from 18px to 12px. Still sits below the NAV.map() list, above the
OfflineSettings divider. Validated + pushed via the usual GitHub Contents
API workflow.
## 2026-09-05 — Bad Crop Audit tool

Added a **Bad Crop Audit** tool to the admin debug screen (alongside
Migrate Blob / Orphan Cleanup), addressing Tonda's request for a way to
detect photos that are cropped too loosely (too much white background left
in the shot).

**New helper:** `computeWhiteRatio(source)` in `src/App.jsx` — samples an
image down to an 80x80 canvas and counts what fraction of opaque pixels are
near-white (r,g,b all >= 245), skipping transparent pixels entirely. Returns
`null` on CORS-tainted canvas failures (mirrors the existing
`computeAvgColor` pattern/thresholds for consistency).

**New component:** `BadCropAuditTool` — same idle/scanning/done state
machine shape as `OrphanCleanupTool`. Scans every can + wishlist item with
an image via `loadImageCrossOrigin` + `computeWhiteRatio`, sorts
descending by white ratio, and lets Tonda adjust a flag threshold (10-80%,
default 35%) with a live-updating results list (thumbnail, name,
collection/wishlist tag, exact % white). This is audit-only — it does not
auto-crop or modify anything; Tonda re-crops flagged photos manually via the
existing edit/crop flow.

Hooked into the debug screen JSX right after `<OrphanCleanupTool .../>`.

Files touched: `src/App.jsx` only — new `computeWhiteRatio` function (near
`computeAvgColor`/`loadImageCrossOrigin`), new `BadCropAuditTool`
component (right after `OrphanCleanupTool`), one new render line in the
admin debug screen. Validated with `@babel/parser` + `esbuild`, verified
live via the GitHub Contents API.

**Not yet done:** threshold/results aren't persisted — rescanning resets
them. Could wire the white-ratio computation into `RecomputeColorsModal`'s
per-photo loop later to avoid a second pass over every image, if scan time
becomes a concern as the collection grows.
## 2026-09-05 (later) — Bad Crop Audit: crop guide overlay

Tonda asked for the Bad Crop Audit tool to show where the picture is
cropped, not just a % white number. Extended it to draw a green bounding-box
overlay on each flagged thumbnail showing exactly where the tight crop
should land.

**Renamed/extended helper:** `computeWhiteRatio` -> `computeCropInfo`.
Same 80x80 canvas sampling pass, but now also tracks min/max x/y of
non-white, non-transparent pixels while it counts white ones (single pass,
no extra cost). Returns `{ ratio, bbox }` where `bbox` is
`{ left, top, right, bottom }` as 0-1 fractions of image width/height, or
`null` if no non-white content was found.

**`BadCropAuditTool` changes:** each flagged row's thumbnail grew from
32x48 to 64x96 and is now wrapped in a `position: relative` container with
an absolutely-positioned bordered `div` (2px solid #22C55E) sized/positioned
from `bbox` percentages — so the green box sits directly over the detected
can/content, with the white margin visible outside it. Added a one-line
legend above the results list explaining the green box. `results` state
now stores `bbox` alongside `item`/`kind`/`ratio`.

Files touched: `src/App.jsx` only — `computeWhiteRatio` renamed to
`computeCropInfo` with bbox tracking added, `BadCropAuditTool`'s scan loop
and flagged-row JSX updated. Validated with `@babel/parser` + `esbuild`,
verified live via the GitHub Contents API.
## 2026-09-05 (later still) — Bad Crop Audit: full-frame border + checkerboard

Tonda clarified: the green content box was fine, but he couldn't tell where
the *photo itself* ends, since both the thumbnail container and most can
photos have white backgrounds — the picture edge was invisible against the
white container. Fixed by:

- Thumbnail container background changed from solid white to a light grey
  checkerboard (CSS `linear-gradient` pattern, 8px squares) so any white
  pixels belonging to the actual photo now visibly contrast against the
  pattern instead of blending into the container.
- Added a 1px solid slate (#64748b) border directly on the thumbnail
  container, which — since the `<img>` fills it via `objectFit: contain` —
  marks the full photo frame boundary.
- Legend above the results list now explains both markers: a grey square =
  full photo frame, a green square = detected content (crop target).

Net effect: Tonda can now see the gap between the outer (grey) frame border
and the inner (green) content box, which is exactly how far the white
margin extends.

Files touched: `src/App.jsx` only — `BadCropAuditTool`'s thumbnail
container styling + legend JSX. Validated with `@babel/parser` + `esbuild`,
verified live via the GitHub Contents API.
## 2026-09-05 (later still) — Bad Crop Audit: simplified to just full-frame border

Tonda tested the previous version (checkerboard + grey full-frame border +
green content box) and asked to drop the green content-detection box
entirely, keeping only a clear border around the whole photo. Simplified:

- Removed the `bbox` overlay `div` and its green (#22C55E) border from
  `BadCropAuditTool`'s flagged-row JSX.
- Removed the two-item legend line (full-frame / detected-content) — no
  longer needed with only one marker.
- Full-photo-frame border upgraded from 1px slate grey to **2px solid
  black** for clearer visibility against the checkerboard background.
- Checkerboard background pattern kept, since it's still what makes the
  photo's own white pixels visible against the thumbnail container.
- `computeCropInfo`'s `bbox` return value is now unused by the UI (ratio
  is still used for flagging/sorting) but left in place in case a future
  version wants it back.

Files touched: `src/App.jsx` only — `BadCropAuditTool`'s legend + flagged-
row JSX. Validated with `@babel/parser` + `esbuild`, verified live via the
GitHub Contents API.
## 2026-09-05 (later still) — Bad Crop Audit: click-through to re-crop

Added click-through editing so Tonda can fix a flagged photo without
leaving the audit tool. Tapping any row in the flagged list now opens the
existing `AddEditModal` (same one used for normal can/wish editing)
pre-filled with that item — its built-in "✂️ CHANGE & RE-CROP" button and
`CropModal` flow handle the actual re-crop + re-upload to Blob, so no new
cropping UI was needed.

**`BadCropAuditTool` changes:**
- New `editEntry` state (`{ item, kind, ratio }`) set when a flagged row is
  clicked; renders `<AddEditModal initial={editEntry.item} .../>` when set.
- `folder` and `extraFields` passed based on `kind` (`"wishlist"`/`["note"]`
  for wishlist items, `"collection"`/`[]` for cans) to match how
  `WishlistPage`/`CollectionPage` already invoke the same modal.
- `allTags` computed locally from `cans`+`wishes` tags so tag-autocomplete
  still works inside the modal.
- On save (`handleSaved`), calls a new `onSaveCan`/`onSaveWish` prop
  (passed in from `StatsPage`, which owns the `cans`/`wishes` state this
  tool reads from) to persist via `db.upsertCan`/`db.upsertWish`, then
  removes that item from the local `results` array — treated as reviewed.
  A manual rescan will re-flag it if the new crop is still too loose.
- Added a small ✂️ hint icon + "tap to re-crop" caption on the flagged list.

**`StatsPage` changes:** passes `onSaveCan`/`onSaveWish` into
`<BadCropAuditTool>` — thin wrappers around `db.upsertCan`/`db.upsertWish`
that also keep `StatsPage`'s own local `cans`/`wishes` state in sync.

Files touched: `src/App.jsx` only — `BadCropAuditTool` (editEntry state,
modal render, handleSaved, clickable rows), `StatsPage` (two new
onSaveCan/onSaveWish callbacks passed as props). No changes to
`AddEditModal` or `CropModal` — reused as-is. Validated with
`@babel/parser` + `esbuild`, verified live via the GitHub Contents API.

## 2026-09-06 — Version system introduced (v1.0.0)

Added a version number so Tonda can tell at a glance whether the deployed
site matches the latest code.

**New file: `src/version.js`** — single source of truth, exports
`APP_VERSION` (currently `"1.0.0"`). Comment in the file documents the
bump convention: patch (1.0.x) for small fixes/tweaks, minor (1.x.0) for
new features, major (x.0.0) for breaking/large changes.

**`src/App.jsx` changes:**
- Imports `APP_VERSION` from `./version.js`.
- `StatsPage` renders a small centered footer below the admin tools
  section (visible to everyone, not admin-gated): `CANVAULT v{APP_VERSION}`.

**Workflow change — going forward:** at the end of every update session,
bump `APP_VERSION` in `src/version.js` (patch/minor/major as appropriate)
and add a new dated `##` entry here in `CLAUDE.md` describing what changed,
*before* considering the session done. This makes the Stats page number a
reliable indicator of "am I on the latest version" and keeps this diary
in sync with every shipped change.

Files touched: new `src/version.js`, `src/App.jsx` (import + Stats footer).
Validated with `@babel/parser` + `esbuild`, verified live via the GitHub
Contents API.

## 2026-09-06 (later) — Version moved to global footer (v1.0.1)

Moved the version display from the Stats-page-only footer to the site's
actual global footer (the "CanVault / tagline" block at the bottom of
`App.jsx`, rendered under every route), so it's visible on every page
rather than just Stats. Removed the standalone Stats-page version line.

`src/App.jsx`: global footer now renders a third line `v{APP_VERSION}`
below the tagline. `StatsPage`'s separate version footer removed.

Bumped `APP_VERSION` to `1.0.1` (patch — display-location change only).

Files touched: `src/App.jsx`, `src/version.js`. Validated with
`@babel/parser` + `esbuild`, verified live via the GitHub Contents API.

## 2026-09-06 (later still) — Page title emoji no longer italic (v1.0.3)

The page `<h1>` (e.g. "🥤 The Collection") had `fontStyle: "italic"` applied
to the whole string including the leading emoji icon, which visually
slanted the emoji glyph. Split the icon and title into separate `<span>`s:
icon stays `fontStyle: "normal"`, title text keeps `fontStyle: "italic"`.

`src/App.jsx`: page title `<h1>` now renders
`<span style={{fontStyle:"normal"}}>{icon}</span> <span style={{fontStyle:"italic"}}>{title}</span>`
instead of italicizing the whole `<h1>`.

Bumped `APP_VERSION` to `1.0.3` (patch — visual-only change).

Files touched: `src/App.jsx`, `src/version.js`. Validated with
`@babel/parser` + `esbuild`, verified live via the GitHub Contents API.

## 2026-09-06 (later still) — Header logo fix re-applied (v1.0.4)

Found that the header logo `<img src="/can.svg">` change from the v1.0.2
entry above had been lost — the header was back to rendering the 🥤
emoji. Root cause: the v1.0.3 session pulled `src/App.jsx` via
`raw.githubusercontent.com`, which appears to have served a stale
(pre-v1.0.2) cached copy, so editing+pushing from that copy silently
reverted the header logo change while applying the title-emoji-italic
fix on top of the old file.

Re-applied the header logo fix (same as v1.0.2: `<img src="/can.svg" alt="CanVault" style={{width:22,height:22}} />`
inside the 38x38 cream circle badge). The "Collection" page-title emoji
fix (non-italic icon span from v1.0.3) is intact and unaffected.

**Lesson reinforced:** always verify pushes via the GitHub **Contents API**
(`api.github.com`), not `raw.githubusercontent.com` — this session
confirmed the CDN can stay stale long enough to cause a real regression,
not just a slow-to-update verification check. Verified this push's
content directly via the Contents API before writing this entry.

Bumped `APP_VERSION` to `1.0.4` (patch — visual regression fix).

Files touched: `src/App.jsx`, `src/version.js`. Validated with
`@babel/parser` + `esbuild`, verified via the GitHub Contents API.


## 2026-09-16 — Keyboard shortcuts, duplicate scanner, bulk upload item removal (v1.1.0)

Three features added in one session:

**Keyboard shortcuts** (Collection page + global):
- "/" focus search, "R" random can, "1"/"2"/"3"/"4" switch view mode (tile/grid2/grid3/grid4)
- Admin: "N" add can, "B" bulk upload, "D" duplicate scan
- In can detail view: left/right arrows browse to prev/next can in the current filtered list (with visible chevron buttons either side of the photo), "E" edit (admin), "Delete" remove (admin, with confirm)
- "Esc" closes any open modal (added to ModalShell itself, respects confirmClose)
- "?" opens a new Keyboard Shortcuts help modal (also reachable from the hamburger menu) — global, works on every page
- All shortcuts are ignored while focus is in any input/textarea/select/contentEditable, so typing is never hijacked

**Duplicate detection**:
- New findDuplicateGroups() — normalizes can names (lowercase, strips punctuation, strips "(copy)"/"copy N" suffixes from the existing COPY button), groups exact normalized-name matches, and also flags near-matches (Dice/bigram coefficient >= 0.72) that additionally share a tag or country (similarity alone was too prone to false positives like "Cola Zero" vs "Cola Light")
- Union-find so chains of matches (A~B, B~C) merge into one group instead of overlapping pairs
- New "DUPLICATES (n)" button in the admin toolbar opens DuplicateScanModal, listing each group with thumbnails, added-date, a per-can DELETE button (with confirm, goes through the existing removeCan), and a "NOT A DUPLICATE" dismiss (session-only, not persisted)
- Orange warning banner appears above the collection (admin only) whenever duplicate groups exist, click-through to the scan modal
- Recomputed via useMemo on the cans array — fine for realistic collection sizes (O(n^2) pairwise scan)

**Bulk upload — delete individual items**:
- Each queued (not-yet-uploaded) photo in BulkUploadModal now has a delete button next to its status icon to drop it from the queue before upload, with a confirm prompt
- removeItem(i) reindexes the per-index state maps (perTagInput, perTagSuggestions, perItemDates) so they stay aligned after an item is spliced out of the middle of the queue

No schema changes, no new dependencies. All existing modals unaffected.


## 2026-09-17 — Persist "not a duplicate" dismissals (v1.1.1)

Follow-up to the duplicate scanner: dismissing a group as "not a duplicate" was
session-only (React state), so it reappeared on next visit. Now persisted:

- loadDismissedDupes() / saveDismissedDupes() — new localStorage helpers (key
  "cv_dismissed_dupes"), same pattern as loadCustomColors/loadTagRoles
- DuplicateScanModal reads the dismissed set on mount and writes to
  localStorage immediately when a group is dismissed
- CollectionPage's duplicateGroups (used for the toolbar badge count and the
  orange warning banner) also filters out dismissed groups, kept in sync via
  a small dismissedDupes state that re-reads localStorage when the scan modal
  closes (closeDuplicatesModal), so the banner/badge match what's in the modal
- Dismissal is keyed by the group's sorted can IDs — if a can in a dismissed
  group is later deleted, that exact group naturally won't reappear anyway;
  a *new* can with a similar name would form a new group and get flagged fresh

Stored per-browser/device (localStorage), not in Supabase — consistent with
how tag colors and tag roles are persisted client-side. No schema change.


## 2026-10-13 — Reupload broken images from the checker (v1.2.0)

Broken Image Checker (inside MigrateBlobTool, Stats page admin section) only
listed records with dead image URLs and told you to find and fix them by hand.
Now each broken row has a "REUPLOAD" button:

- Opens AddEditModal pre-filled with that can/wish (folder "collection" or
  "wishlist", note field for wishes) so a new photo can be picked and cropped
- On save, MigrateBlobTool.handleReuploaded persists via new onSaveCan /
  onSaveWish props (db.upsertCan / db.upsertWish + local state update, same
  wiring as BadCropAuditTool) and removes the record from the broken list
- Files touched: src/App.jsx (MigrateBlobTool + its call site in Stats),
  src/version.js

No schema changes, no new dependencies.


## 2026-10-14 — Crop badly-cropped photos in place (v1.2.1)

Bad Crop Audit used to open AddEditModal, which forced picking a file from the
device to re-crop. Now tapping a flagged photo crops the EXISTING image:

- BadCropAuditTool.openCrop fetches the current image as a blob (avoids canvas
  CORS tainting) and opens CropModal directly on it
- handleCropDone compresses (compressCanPhoto), recomputes avgColor, uploads to
  /api/upload (collection/ or wishlist/ folder), saves via onSaveCan/onSaveWish,
  deletes the old blob (deleteOldBlobIfReplaced), and drops the item from the list
- Errors (load/upload failure) shown inline above the list with a dismiss link
- AddEditModal is no longer used by BadCropAuditTool; file touched: src/App.jsx


## 2026-10-14 — Fix crop editor mapping + autodetect (v1.2.2)

Two bugs made re-crops come out different from what the editor showed:

- CropModal's <img> was width:100% + object-fit:contain, so tall/narrow photos
  were letterboxed. The crop box is stored as fractions of the *element* but
  doCrop applies them to the *natural* image size, so a box drawn tightly around
  the can cropped the wrong (too narrow, off-center) strip. The .crop-area
  wrapper now shrinks to the image (width:fit-content, img width/height:auto,
  max 100% / 55vh), so element fractions == image fractions.
- CropModal onLoad auto-sets the box to the opaque bounds of transparent images.
  Added prop autoDetect (default true, unchanged for normal uploads); Bad Crop
  Audit passes autoDetect={false} so it starts with the full image selected.

Only src/App.jsx (CropModal + BadCropAuditTool) and src/version.js touched.


## 2026-10-15 — Collage view (v1.3.0)

New "collage" view mode: cans tiled edge-to-edge like a collage, no cards,
borders, labels or gaps.

- viewMode "collage" added (NOT part of GRID_MODES, so Ctrl+scroll zoom skips it);
  toggle button ▩ in SortBar, keyboard shortcut "5", persisted in ?view=collage
- gridColumnsFor: 4 cols on mobile, repeat(auto-fill, minmax(96px, 1fr)) on desktop;
  grid gap is 0 in collage mode
- New CollageCard component (3:4 cell, image object-fit: contain, hover scales 1.18
  with raised z-index, name on title tooltip, admin pin button kept). Used by both
  Collection and Wishlist (isWish dims/greys items like WishGridCard)
- Files touched: src/App.jsx, src/version.js


## 2026-10-15 — Collage view as justified rows (v1.3.1)

Collage was a fixed-column grid; now it is organised in ROWS (photo-wall style).

- Collage container is `display:flex; flex-wrap:wrap; gap:0` instead of CSS grid columns
- CollageCard sizes itself by the image's natural aspect ratio (flex-grow = ratio*100,
  flex-basis = ratio*rowH; ratios cached in module-level `_collageAspect`, default 0.6
  until the image loads) so every row has equal height and fills the full width
- rowH prop: 160px desktop, 100px mobile. A trailing `flexGrow:9999` spacer stops the
  last row stretching. Removed collage case from gridColumnsFor
- Files touched: src/App.jsx, src/version.js

## 2026-10-15 — Color sort starts at red (v1.3.2)

Sort-by-color put crimson/pink-red cans (hue ~330-360°) at the very END of the
spectrum because hue 0° was the start. Now the hue wheel is rotated by +30° in
`colorSortKey` (`(h + 30) % 360`), so the spectrum begins at crimson/pink-red,
then red → orange → yellow → green → blue → purple, grayscale last.

- Files touched: src/App.jsx, src/version.js

## 2026-10-15 — App icon fix (v1.3.3)

Installed PWA icon looked broken on Android (dark square inset in a white frame, tiny can,
solid-white highlight). Causes: launcher treated the icons as non-adaptive and framed them; the
`any` icons were transparent; the can was far too small; and cairosvg ignored the 8-digit hex
alpha (`#ffffff22`) so the highlight rendered solid white.

- Regenerated all icons from the can.svg shapes via cairosvg, with highlight as
  `fill="#fff" fill-opacity="0.22"`. Opaque `#1a0a0a` background on every icon.
- Maskable: can scaled to 0.8 so it sits inside the 80% safe zone. `any`: scaled 0.95.
- Added `icon-192-maskable.png` and `apple-touch-icon.png` (180px); manifest lists 192/512 any +
  192/512 maskable with `?v=3` cache-bust; `background_color` now `#1a0a0a`.
- `sw.js` SHELL_CACHE bumped v5 -> v6 so old precached icons are dropped.
- To refresh on a phone: uninstall the old home-screen app and reinstall (Android may take a
  while to update the installed icon on its own).
- Files touched: public/icon-*.png, public/apple-touch-icon.png, public/manifest.json,
  index.html, public/sw.js, src/version.js

## 2026-10-15 — v1.3.4: Instagram-style detail view

**What:** `DetailModal` now uses a two-column layout on desktop (viewport > 760px): large can image on the left (up to ~74vh tall) with prev/next arrows beside it, all info on the right (name pill, date, countries, note, tags, share / edit / copy / remove), left-aligned. Mobile keeps the stacked layout with a slightly larger image.

**Why:** can image was too small in the detail view (220px wide cap, 45vh).

**Files touched:** `src/App.jsx` (`ModalShell` gained optional `maxWidth` and `padding` props, defaults unchanged; `DetailModal` rewritten using `useIsMobile(760)`), `src/version.js`.

## 2026-10-16 — v1.3.5: delete individual cans in bulk upload

**What:** In the Bulk Upload modal the 🗑 button now also appears on cans that were already uploaded: it deletes that can from the collection (DB row + blob image, via the app's `removeCan`) after a confirm, and drops it from the list. Not-yet-uploaded photos keep the old "remove from queue" behaviour. The button is hidden while an upload is running, so list indexes can't shift under `uploadAll`.

**Why:** a mistaken photo could only be removed before upload; after upload it needed a trip to the collection to delete it.

**Files touched:** `src/App.jsx` (`BulkUploadModal` gets `onDelete` prop, items store `canId`; wired to `removeCan` where the modal is rendered), `src/version.js`.

## 2026-10-16 — v1.4.0: duplicate warning when uploading

**What:** Adding a can (Add modal) or uploading in bulk now shows an orange warning when a very similar can is already saved: thumbnail, name and reason ("same name" / "similar name (87%)") for up to 3 matches. Live as you type the name/tags, never blocks saving. Bulk Upload also compares against earlier items in the same batch. The Wishlist add modal checks against the wishlist. Editing an existing can shows no warning.

**How:** new `findSimilarCans()` + `DuplicateWarning` next to the existing duplicate scanner, reusing `normalizeCanName` and `diceCoefficient`. Match = same normalized name, OR name similarity >= 85%, OR >= 72% with a shared tag/country (same rule as the Duplicates scan, plus the stricter no-tags rule since the name is typed before tags). `AddEditModal` and `BulkUploadModal` got an `existingCans` prop.

**Files touched:** `src/App.jsx`, `src/version.js`.

## 2026-10-17 — v1.4.1: Stats page works offline

**What:** With offline mode on and no connection, the Stats page showed placeholder (sample) data instead of the real collection.

**Why:** `getWallPhotos()` was the only fetch on the Stats page not routed through `cachedFetch`, so offline it threw; the single `Promise.all` then hit the catch block and replaced everything with `SAMPLE_CANS`/`SAMPLE_WISHLIST`.

**Fix:** `getWallPhotos()` now uses `cachedFetch("wall_photos", …)`; `forceSync()` also caches wall photos (non-fatal if the table is missing). `StatsPage` loads cans / wishlist / wall photos with `Promise.allSettled`, so one failing source no longer replaces real data with samples. Users need to open the app online once (or press "Sync now") after updating so wall photos get cached.

**Files touched:** `src/db.js`, `src/App.jsx`, `src/version.js`.

## 2026-10-17 — v1.4.2: color sort tests

**What:** Added a unit test suite for "sort by color". The pure color helpers (`hexToHsl`, `colorSortKey`, and a new `compareColorHex` comparator) moved out of `App.jsx` into `src/colorSort.js` so they can be tested without React. `App.jsx` now imports them; behaviour is unchanged.

**Tests** (`src/colorSort.test.js`, run with `npm test`, Node built-in runner, no new dependencies), 19 cases covering:
- **Spectrum order:** primaries, full hue wheel in 30° steps, pink-red leading the spectrum, grays last (black → white), darker shades before lighter within a hue.
- **Sensitivity:** grayscale threshold (s < 12) with a tinted gray (s≈7) and a near-threshold hued color (s≈12.3); a one-step RGB change across the threshold flips the bucket; tiny RGB noise keeps near-identical colors together; the spectrum seam at hue 330° (just above starts the spectrum, just below ends it).
- **Median vs average:** reference per-channel mean and median over 9 red pixels + 1 blue outlier. The mean drifts darker and sorts before pure red; the median matches pure red. These are test-only reference helpers. The app still uses the count²-weighted histogram mean in `computeAvgColor`.

**Files touched:** `src/colorSort.js` (new), `src/colorSort.test.js` (new), `src/App.jsx`, `package.json` (`test` script), `src/version.js`.

## 2026-10-17 — v1.5.0: selectable color methods (admin only)

**What:** Seven ways to compute a can's `avgColor`, switchable from the admin Recompute Colors modal (🎨 Recompute Colors → "Colour method"). Methods: Current (the existing v1.2 algorithm, unchanged output), Fine histogram (120px, 12-step buckets, top 5), Coarse histogram (40px, 48-step buckets, top 2, linear counts), Vivid histogram (current plus a saturation boost), Plain mean, Saturation mean, Median.

**Compare:** "Compare all methods on 8 cans" runs every method on 8 cans spread evenly across the collection and shows a table of swatches with the photo thumbnail. Click a method name or swatch to make it active.

**Scope:** The chosen method is stored in localStorage (`cv_color_method`) and used only when `cv_admin` is set. Public visitors always get "current". The active method applies to new uploads (Add, Bulk Upload, Add-to-wishlist) and to Recompute. Existing stored colors are not changed unless recomputed.

**How:** New pure module `src/colorMethods.js` (method table, `computeColorFromPixels`, active-method getters and setters). `computeAvgColor(source, methodId)` in `App.jsx` now takes the method and its sample size. `ColorMethodLab` sits inside `RecomputeColorsModal`. Tests in `src/colorMethods.test.js`; `npm test` runs them with the color sort suite (29 total).

**Files touched:** `src/colorMethods.js` (new), `src/colorMethods.test.js` (new), `src/App.jsx`, `package.json` (test script), `src/version.js`.

## 2026-10-17 — v1.6.0: all colour methods stored per can, combinable sort switches (admin)

**What:** Every add, bulk upload, crop edit and Recompute now computes all 7 colour methods for a photo at once and stores them per can in a new `cans.color_methods` jsonb column (`{ current: "#…", vivid: "#…", median: "#…", … }`). `avgColor` is still set from the active method, so public sorting is unchanged. When signed in, the Collection's "Sort by color" shows switches above the sort bar:
- **Method:** ◀ ▶ click-through and pills; the whole collection re-sorts by that method's colour.
- **START:** where the hue spectrum starts (red / crimson / magenta).
- **GREYS:** grey sensitivity (strict / normal / loose), saturation threshold 5 / 12 / 25.
- **WITHIN:** order inside one hue (dark→light, light→dark, vivid first, muted first).
- **GREY ORDER:** black→white or white→black.

The switches combine freely. Admin choices persist in localStorage (`cv_color_sort`). Public visitors get the original sort. The Wishlist is unchanged and still sorts by `avgColor`.

**Required once:** run `supabase/migration_color_methods.sql` in the Supabase SQL editor. Until then, saves still work (the app drops the `color_methods` field and logs a warning), but the method switches have nothing to read. Cans without per-method colours show a warning in the switch panel. Run Recompute Colors (missing ones) to fill them in.

**How:** `src/colorSort.js` gets `colorSortKeyWith` / `compareColorHexWith` (a scope object) and `colorValueOf`. The default scope reproduces the old ordering exactly (tested). `src/App.jsx`: `computeAllColorMethods`, `useColorSortPrefs`, `ColorSortControls`, `sortCans(…, colorOpts)`. `src/db.js`: `upsertCan` writes `color_methods` and retries without it if the column is missing; `rowToCan` maps it.

**Files touched:** `src/colorSort.js`, `src/colorSort.test.js` (36 tests total with `npm test`), `src/App.jsx`, `src/db.js`, `supabase/migration_color_methods.sql` (new), `src/version.js`.

## 2026-10-17 — v1.7.0: tester sign-in and colour voting

**What:** A second sign-in, "tester", separate from the admin password. Testers can see the advanced Stats section (JSON export), the colour sort switches on the Collection page, and a voting panel. They cannot upload, edit, bulk-edit, delete, pin-manage or run Recompute Colors. The Stats debug screen button stays admin-only. The voting panel sits under the switches and lets any signed-in viewer pick the best colour method. One vote per browser (`cv_voter_id`), changeable; each vote records the switch settings in use, so combinations can be compared.

**How:** `checkPw` returns `"admin"` / `"tester"` / `null`. App state `isTester` (`cv_tester` flag) and `canAdvanced = isAdmin || isTester`. `CollectionPage` and `StatsPage` take `canAdvanced`; write actions still use `isAdmin`. Sign-out clears both flags. `ColorVotePanel` uses `db.getColorVotes` / `db.setColorVote` (table `color_votes`, one row per voter). `tallyVotes` in `colorMethods.js` (tested).

**Required once:** run `supabase/migration_color_votes.sql`. Until then the panel shows an error and votes don't save.

**Limits:** Gating is client-side. The tester and admin passwords are in the bundle, and the Supabase anon key allows writes, so a determined person could bypass the UI. Real enforcement needs RLS policies and server-side checks.

**Files touched:** `src/App.jsx`, `src/db.js`, `src/colorMethods.js`, `src/colorMethods.test.js` (37 tests with `npm test`), `supabase/migration_color_votes.sql` (new), `src/version.js`.

## 2026-10-17 — v1.7.1: voting on exact configs

**What:** Votes are now for a *config* — a colour method plus the sort switches (start hue, grey sensitivity, within-hue order, grey order) — e.g. "Median · red · normal greys". The vote panel shows the current config, a "Vote for this config" button, and a ranking of all configs voted on (best first, bar + count, your vote starred). Tapping a ranked config loads it into the switches so you can see the collection sorted that way. Same-config votes group together regardless of how the votes were recorded.

**How:** `src/colorMethods.js`: `normalizeScope`, `configKey`, `configLabel`, `tallyConfigs`. `ColorVotePanel` in `App.jsx` takes `methodId`/`scope`/setters. No schema change: votes already stored method + scope.

**Files touched:** `src/colorMethods.js`, `src/colorMethods.test.js` (40 tests with `npm test`), `src/App.jsx`, `src/version.js`, `CLAUDE.md`.

## 2026-10-17 — v1.7.2: tester share link

**What:** A URL of the form `/?tester=<token>` signs the viewer in as a tester, then strips the token from the address bar. The token is separate from the tester password, so sharing the link doesn't expose the password. Testers get the same access as a password sign-in (read-only plus voting). Revoke by changing `_TT` in `App.jsx` and redeploying, which invalidates existing links.

**How:** `_TT` holds the base64 token, `checkTesterToken` compares it, and a mount effect in `App` reads and clears the parameter.

**Files touched:** `src/App.jsx`, `src/version.js`, `CLAUDE.md`.

## 2026-10-17 — v1.8.0: exact start hue and floating colour settings

**What:** The start hue is now any degree 0–359°, set with a slider, a number box, or named presets (red, orange, yellow, green, blue, purple, magenta, crimson). A preview bar shows the colours in sort order from the chosen start. The colour switches moved into a floating "🎨 Colour settings" panel (bottom-right, opened from the Collection page) so they can be changed while scrolling. Labels show the start as a name when it's a preset, otherwise as "start N°".

**Compatibility:** the stored `hueStart` is still the rotation, so existing votes keep their meaning. The UI shows the start hue as `(360 − hueStart) mod 360`. Old votes relabel automatically (e.g. `hueStart` 30 → crimson, 60 → magenta, 0 → red).

**How:** `colorSort.js` gains `startHueOf`, `hueStartFromStartHue`, `START_HUE_PRESETS`. `colorMethods.js` labels use the start hue. `App.jsx` gains `StartHuePicker` and the floating panel in `CollectionPage`.

**Files touched:** `src/App.jsx`, `src/colorSort.js`, `src/colorMethods.js`, `src/colorMethods.test.js` (41 tests with `npm test`), `src/version.js`, `CLAUDE.md`.

## 2026-10-17 — v1.8.1: share link sign-in fix

**Bug:** `?tester=` was read in a top-level `useEffect`, but `CollectionPage` runs an effect that rewrites the URL query from its own filter state. Child effects run first, so the token was stripped before the sign-in check.

**Fix:** the token is read in the `useState` initializer for `isTester`, during the first render, before any effects. The effect now only removes the parameter from the address bar.

**Files touched:** `src/App.jsx`, `src/version.js`, `CLAUDE.md`.

## 2026-10-18 — v1.8.2: signed-in role in burger menu

**What:** The ☰ menu now shows a "Signed in as" line above the sign-in/sign-out button: DEV (admin password), TESTER (tester password or share link), or GUEST (not signed in). Czech labels: VÝVOJÁŘ / TESTER / HOST.

**How:** Pure display in the `mob-menu` block of `App.jsx`, using the existing `isAdmin`, `isTester` and `cz` values.

**Files touched:** `src/App.jsx`, `src/version.js`, `CLAUDE.md`.

## 2026-10-18 — v1.8.3: testers are read-only

**Bug:** The Stats page's advanced section (opened to testers in v1.7.0) also contained the migration tool, orphan-photo cleanup and bad-crop audit, which write to the database and delete stored photos. Testers could reach them.

**Fix:** those three tools now render only when `isAdmin` is set. The export and advanced stats remain visible to testers and admins. The other edit, crop, copy, remove, pin and bulk actions were already admin-only and were checked again.

**Files touched:** `src/App.jsx`, `src/version.js`, `CLAUDE.md`.

## 2026-11-03 — v1.8.4: works on Kindle / e-reader browsers

**Bug:** On a Kindle, the page showed the diagnostic overlay ("CanVault couldn't load"), meaning the React bundle never mounted. The default Vite build emits modern ES module JavaScript (and newer syntax) that the Kindle's old browser cannot parse.

**Fix:** added `@vitejs/plugin-legacy` (devDependency, plus `terser`). `vite.config.js` now also builds an ES5-compatible bundle with polyfills and serves it through the `nomodule` fallback. Modern browsers still load the normal bundle; old browsers load the legacy one. The inline diagnostic overlay in `index.html` is unchanged.

**Not yet verified on a device:** the build succeeds and emits the legacy chunks, but this has not been tested on a real Kindle. If it still fails, the diagnostic overlay will show it, and the next suspects are memory limits or missing browser APIs.

**Files touched:** `vite.config.js`, `package.json`, `src/version.js`, `CLAUDE.md`.

## 2026-11-03 — v1.8.5: lazy-load can photos (Kindle freeze)

**Symptom:** on an 11th-gen Kindle (default "Web Browser") the app now loads, the icon spins, then the page stops responding.

**Likely cause:** the collection and wishlist grids render every can's full-size photo at once. An e-reader can't decode that many images, so the main thread locks up.

**Fix:** `loading="lazy" decoding="async"` on the can and wish photo `<img>` tags in `App.jsx`, so only visible photos load. Older WebKit versions may ignore `loading="lazy"`; if the freeze persists, the next step is serving thumbnails instead of full-size images in grids.

**Not verified on a device.**

**Files touched:** `src/App.jsx`, `src/version.js`, `CLAUDE.md`.

## 2026-11-03 — v1.8.6: revert lazy-load photos

**Why:** v1.8.5 added `loading="lazy"` to can and wish photos. On Tonda's phone some photos stopped appearing, so the change was reverted. It did not fix the Kindle freeze.

**Root cause (Kindle):** photos are stored as full-size, uncompressed uploads (`api/client-upload-token.mjs`), so each can photo is several MB. An e-reader can't decode many of these. The real fix is thumbnails: generate a small copy in the browser at upload, store its URL in a new column, and use it in grids. This needs a Supabase migration, so it is not done yet.

**Files touched:** `src/App.jsx`, `src/version.js`, `CLAUDE.md`.

## 2026-11-03 — v1.9.0: /low page for low-power devices

**What:** `canvault.vercel.app/low` is a separate, minimal page (`low.html` + `src/low.js`). It has no React, no service worker, no fonts or animations. It shows a searchable text list of cans (name, tags, countries). Photos load only when the user taps "Show photo", one at a time.

**Why:** the full app freezes and crashes on an 11th-gen Kindle. The low page avoids the main bundle and the heavy photo grids.

**Limits:** it still uses full-size photos (no thumbnail pipeline yet), so photos can be slow on the device. It's read-only: no adding, editing or tagging. Vite builds it as a second entry point; `vercel.json` rewrites `/low` to `/low.html`.

**Files touched:** `low.html`, `src/low.js`, `vite.config.js`, `vercel.json`, `src/version.js`, `CLAUDE.md`.

## 2026-12-09 — v1.9.1: /personal static test page

**What:** `canvault.vercel.app/personal/` is a plain static HTML page (`public/personal/index.html`, no CSS, no React) that embeds NASA/STScI's Roman Milky Way Core deep-zoom viewer via an iframe to `versa.stsci.edu`. It is a test page for hosting standalone HTML on the CanVault domain.

**How it's served:** Vite copies `public/` to the build root, and Vercel serves real files before applying the catch-all `/(.*)` → `/index.html` rewrite in `vercel.json`. Use the trailing slash (`/personal/`). The first attempt failed only because the file had not been committed to the repo.

**Notes:** `sw.js` is network-first, so the page is not cached stale. If the iframe ever shows blank, check whether STScI changed its framing headers or whether a CSP `frame-src` is needed.

**Security note:** this file's "Credentials & Access" section contains the Supabase service role key in plain text. If the repo is, or ever was, public, rotate that key in the Supabase dashboard and move it to Vercel env vars only.

**Files touched:** `public/personal/index.html`, `src/version.js`, `CLAUDE.md`.

## 2026-12-09 — v1.9.2: public random-can API

**What:** `GET /api/random-can` (`api/random-can.mjs`) returns one random can as JSON: `{ id, name, image, tags, countries, link }`. CORS is open (`*`), responses are `no-store`, only cans with a photo are picked. `link` is the `?can=ID` deep link into CanVault.

**Why:** lets other websites show a random can with a small HTML block (fetch + `<img>`), without exposing any Supabase key.

**Security:** read-only, uses `VITE_SUPABASE_ANON_KEY` (not the service role key). Needs the `cans` table to allow public `select` (already true, the app reads it with the anon key).

**Security cleanup:** the plaintext Supabase service role key was removed from the "Credentials & Access" section of this file. It is still in git history, so rotate it in the Supabase dashboard and update `SUPABASE_SERVICE_ROLE_KEY` in Vercel.

**Files touched:** `api/random-can.mjs`, `src/version.js`, `CLAUDE.md`.

## 2026-12-25 — v1.10.0: "Not emptied yet" section

**What:** cans tagged `full` (`SHELF_TAG` in `src/App.jsx`) are shown in their own section below the Collection grid instead of in the grid itself. They are owned but not empty yet and have no hi-q photo.

**How it works:** same `cans` table, tags and lists; no migration. Search, tag/country filters, sort, view mode and pinning apply to both sections. Detail-modal arrows stay within one section. Admins get an add button in the section that pre-fills the tag. Removing the tag moves a can into the main grid.

**Unchanged:** the "cans in vault" count now excludes tagged cans, but Stats, export, `/low` and `/api/random-can` still include them.

**Files touched:** `src/App.jsx`, `src/version.js`, `CLAUDE.md`.

**Workflow (from 2026-12-25):** Tonda asked that CanVault changes always be pushed to `main` (which auto-deploys).

## 2026-12-25 — v1.10.1: "Not emptied yet" moved to the top

**What:** the section now sits above the main Collection grid (below the filters and sort bar), with a divider under it.

**Files touched:** `src/App.jsx`, `src/version.js`, `CLAUDE.md`.

## 2026-12-25 — v1.10.2: fix shared `?can=ID` links

**What:** shared links now open the can's detail modal.

**Root cause:** the filter-to-URL sync effect ran on mount and replaced the address with `/`, removing `?can=` before Supabase returned. The id is now read into state on the first render (`deepLinkId`); the `skipUrlSync` workaround is gone.

**Files touched:** `src/App.jsx`, `src/version.js`, `CLAUDE.md`.
