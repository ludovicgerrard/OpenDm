# Changelog

All notable changes to OpenDM are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/); versioning is semantic
(MAJOR.MINOR.PATCH): PATCH = fixes, MINOR = features, bumped **before** every
deploy so the running exe always reports its true version (About page,
engine.log, exe metadata — all read the workspace version from `Cargo.toml`).

## [1.2.9] — 2026-12-16

### Changed
- Test release for the in-app updater. Bundles the 1.2.1–1.2.8 UI normalization
  (single 12 px type scale, consistent spacing/buttons/switches, compact bars,
  pinned panel headers) and the yt-dlp speed fix. No new behavior in this bump.

## [1.2.8] — 2026-12-16

### Fixed
- **YouTube download speed in the detail panel** — yt-dlp progress now stores
  its speed as an f64 bit pattern like the HTTP ticker, so the 1.5 s list and
  600 ms details polls no longer overwrite the real speed with a near-zero
  value. Progress events are EMA-smoothed (0.7/0.3), with transient
  "Unknown B/s" keeping the last known speed; ETA uses the smoothed value.

## [1.2.7] — 2026-12-16

### Changed
- **Pinned panel headers** — the detail panel keeps its title and action buttons
  fixed while only its body scrolls; the analyze popup does the same for the
  card head (thumbnail, title, Download/Details), with only the expanded detail
  area scrolling.
- Modal buttons now use the same compact 24 px size as the detail toolbar.

## [1.2.6] — 2026-12-16

### Changed
- **Tighter chrome** — the header is 48 px tall (was 56) and the select-all /
  Compact bar is 32 px (was 44); the boot skeleton matches the new header.
- **Smaller switches** — 16×28 px with a 12 px thumb, applied to Auto download,
  Compact view and all Settings toggles.

## [1.2.5] — 2026-12-16

### Changed
- **Uniform button sizes** — all action buttons render at 32 px (32×32 icon
  buttons), including the header bell/gear; the detail-panel toolbar uses a
  compact 24 px variant.

## [1.2.4] — 2026-12-16

### Changed
- **Consistent component spacing** — cards, rows and controls use 12 px padding,
  page content 16 px, and gaps/margins/stacks 8 px. Functional exceptions stay
  (input icon offsets, sticky save-bar clearance, modal offset, compact rows).

## [1.2.3] — 2026-12-16

### Changed
- **One font size across the whole UI** — all text now uses a single 12 px scale;
  the 10/14/16/18 px variants in the header badge, lists, status pills, details
  pane and Settings are gone. Body text inherits the same 12 px base size.

## [1.2.2] — 2026-12-16

### Changed
- **Settings has its own back bar** — the global header (auto-download switch,
  link box, bell and gear) is hidden on `/settings`; a single *← Back to
  downloads* button returns to the download list. The analyze popup no longer
  opens over the Settings page.

## [1.2.1] — 2026-12-16

### Changed
- **Header "Settings" is now an icon** — the text label in the top-right nav is
  replaced by a gear (lucide `Settings`) button matching the bell's styling
  (icon-only, `bg-accent` when active, `aria-label`/`title` kept for tooling and
  screen readers).

## [1.2.0] — 2026-12-14

### Added
- **In-app updater** — Settings → About → *Check for updates* checks the signed
  `latest.json` on GitHub Releases (Tauri updater plugin, passive NSIS install,
  progress + confirm, relaunch after install). Releases are signed in CI
  (`TAURI_SIGNING_PRIVATE_KEY` secret; public key pinned in `tauri.conf.json`),
  and updates only become visible once a draft release is **published** —
  the test-first release gate is unchanged.
- **Windows ships NSIS only** — the MSI (`perMachine` → `C:\Program Files`) is
  no longer built: OpenDM's portable layout writes `tools/` + JSON state next
  to the exe, which a standard user cannot do under `Program Files`.

## [1.1.0] — 2026-11-14

### Added
- **MIT LICENSE** — free use, modification and distribution, including
  commercial use (`LICENSE`, declared in the crate metadata).
- **Compact view on the Home downloads list** — a `Compact` switch (right end of
  the select-all header line) toggles dense single-line rows; preference
  persists across restarts (`opendm-ui` store, `compactHome`).
- **Graceful exit** — tray → Exit stops every running download/background job
  first (`Engine::shutdown()`: pause all, 600 ms grace, force PAUSED, persist,
  clear the parse slot); even a force-kill of the app leaves zero orphan
  yt-dlp/ffmpeg processes.

### Fixed
- **yt-dlp pause/delete never stopped downloads** (root cause proven live via
  WebView2 CDP): the official yt-dlp.exe is a PyInstaller onefile build that
  spawns a second worker process — killing the spawned bootloader left the
  worker orphaned and downloading. Every spawned yt-dlp (download AND `-J`
  parse) is now assigned to a Windows **Job Object** with KILL_ON_JOB_CLOSE;
  pause/cancel terminates the whole tree, and app death takes every tree with it.
- Deleting a mid-download job now also sweeps its orphan `.part`/`.ytdl`
  fragments (previously some survived, e.g. killed jobs with no tracked outputs).
- Playlist URLs hijacked single downloads — `--no-playlist` on every yt-dlp
  download call.
- Light theme rendered near-black until the first toggle (hard-coded
  `#09090b` pre-paint background); theme now applies pre-paint from the
  persisted store, with themed scrollbars.
- Version single-source-of-truth: `tauri.conf.json` dropped its hardcoded
  `version` so About / engine.log / exe metadata all derive from `Cargo.toml`.

## [1.0.0] — baseline

Initial stable release: download engine (classic + HLS + yt-dlp), batch
download page, browser-extension capture, tools manager, tray, plugin
WebSocket server.
