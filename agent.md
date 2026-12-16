# agent.md — technical reference for agents working on OpenDM

Everything an agent needs to **update, upgrade or debug** this app without breaking it.
Written from the actual code (workspace version 1.0.0). When this file and the code
disagree, the code wins — then fix this file.

---

## 0. Ground rules (non-negotiable)

1. **The Rust contract is frozen.** The 18 Tauri commands, 4 event names, WS message
   shape and on-disk JSON fields are relied on by the frontend adapter and the
   extension. Add things; don't rename or reshape them.
2. **Owner-managed, never touch:** git history (no filter-repo/force-push),
   `ext_priv.pem` / `ext_key.txt` (removed from tracking — key rotation is done).
3. **`deploy.sh` never overwrites user data** (`OpenDM.json`, `jobs.json`,
   `ui-state.json`, `tools/`, `logs/`, `tmp/`, downloads).
4. **Never log cookie values.** Only `cookiesSent: bool` is exposed anywhere.
5. The idealized docs (`BACKEND_INTEGRATION.md`, `SETTINGS_PAGE.md`) describe an
   **imaginary** backend (`parse_url`, `start_download`, `download://…`) — those
   command names do **not** exist here. The authority is
   `MIGRATE_TO_NEW_FRONTEND.md` (kept in the owner's local frontend folder,
   outside this repo) — this file
   inlines everything important from it, so you don't need the external docs.

---

## 1. Repo map

```
Cargo.toml                  workspace (resolver 2): version 1.0.0, edition 2021
                            release: opt-level 2, strip, lto off
.cargo/config.toml          cross-compile: linker x86_64-w64-mingw32-gcc (+ar)
crates/
  opdm-core/   (lib)        engine + everything non-UI
    src/cfg.rs              Settings, OpenDM.json, app_dir(), UA/mime helpers
    src/job.rs              JobCore, states ST_*, uuid(), filename sanitize
    src/dlm.rs              Engine singleton, queue/start/pause/resume/stop/remove
    src/db.rs               jobs.json persist/restore (DbJob)
    src/ytdlp.rs            yt-dlp pipeline, parse slot, tool manager
    src/wssrv.rs            RFC6455-subset WebSocket server
    src/diag.rs             logs/engine.log (+engine.log.1, ~2 MB rotate)
  opdm-app/    (bin OpenDM) Tauri 2 app: IPC commands, WS sink, event pump
    src/main.rs             setup + 18 commands
    tauri.conf.json         productName OpenDM, identifier app.opendm.desktop,
                            frontendDist webui/dist (NO devUrl), withGlobalTauri
    capabilities/default.json  REQUIRED (see §9.1)
    webui/                  React frontend (builds → dist/, embedded at compile time)
  opdm-host/   (bin OpenDMMsgHost)  native-messaging host (extension fallback)
extension/                  Chrome/Brave/Edge extension (MV3), mirrored on deploy
ext_id.txt                  pinned extension ID (single source for the NM manifest)
deploy.sh                   build + deploy program files to the install folder
README.md, TODO.md          user docs / backend-addition backlog
```

Core dependencies: `serde/serde_json`, `url`, `sha1`+`base64` (WS handshake),
`ureq 2.10` (tls+gzip — all HTTP), `dirs 6`, `aes`+`cbc` (HLS AES-128),
`zip 2` (deflate — tool archives). App: `tauri 2` (`tray-icon` + `image-ico`; **no `devtools` feature on purpose** —
production must have no debug surface, debug builds get devtools automatically). Host: `serde_json`,
`sha1`, `base64`.

Frontend stack: React 19 + TypeScript, Vite 8, Tailwind CSS 4 (+ tw-animate-css,
@fontsource-variable/schibsted-grotesk), shadcn-style `components/ui/*`, Zustand 5,
react-router 7 (**hash router**), react-resizable-panels **^2** (v4 is a different
API — do not upgrade), lucide-react, @tauri-apps/api 2.

---

## 2. Runtime layout (portable install)

App dir = **folder of the exe** (`cfg::app_dir()`), i.e. `%USERPROFILE%\OpenDM\`:

```
OpenDM.exe            Tauri app (UI embedded in the binary)
OpenDMMsgHost.exe     native-messaging host
OpenDMMsgHost.json    NM manifest {name:"app.opendm.host", path:"OpenDMMsgHost.exe",
                      allowed_origins:["chrome-extension://<EXT_ID>/"]}
WebView2Loader.dll
extension/            load-unpacked in the browser (see §7)
OpenDM.json           settings (schema §5.4)
jobs.json             full job list incl. segment positions + cookies (schema §5.5)
ui-state.json         leftover from the old UI, harmless, unused
tools/                yt-dlp.exe, deno.exe, ffmpeg.exe, ffprobe.exe (managed installs,
                      single exes — `tool_path` expects exactly that layout)
logs/engine.log(.1)   diagnostic trail — **debug builds only**; a release exe
                      writes nothing here (existing files are stale leftovers)
tmp/                  in-flight parts (also parts_dir() beside HLS meta.json)
```

Windows registry (already registered, points at the deployed JSON):
`HKCU\Software\{Google\Chrome|BraveSoftware\Brave-Browser|Microsoft\Edge}\NativeMessagingHosts\app.opendm.host`.

**Tray behavior** (since the close-to-tray change): the window X button hides the
window — the engine, downloads and the WS server keep running. The tray icon
(`icons/icon.ico`) has a menu (**Open OpenDM** / **Exit**); left-click reopens the
window. The only real quit is the tray menu's Exit (`app.exit(0)`); any other
`ExitRequested` (all-windows-closed) is prevented in the run-event handler.

**Single instance**: `tauri-plugin-single-instance` is registered as the **first**
plugin — a second `OpenDM.exe` launch exits instantly and just shows/focuses the
running window (also works when hidden in the tray).

---

## 3. Data flow (every entry point funnels through the parse slot)

```
extension (WS add/takeover, NM fallback) ─┐
header paste box (add_download)           ─┴→ parse slot (sticky, seq-ordered)
                                            parse-state event / parse_state poll
                                                     ▼
                                          UI bell popup tab: name + quality pick
                                                     │ parse_confirm(url,kind,
                                                     │  filename,fmt,referer,cookies)
                                                     ▼
                          engine().queue() [classic] or queue_ytdlp() [yt-dlp]
                                                     │ ST_QUEUED → ST_RUNNING
                                                     ▼
                     workers (multi-segment HTTP / HLS / yt-dlp subprocess)
                                                     │
                            Ev::Progress / Ev::State → "job-update" events
                            (+ 1.5 s list poll reconciles everything)
```

The slot is **sticky**: it survives until `parse_clear`/`parse_confirm`, so the UI
must poll `parse_state` too (the window can be hidden when the event fires). The
event emitter also **raises/focuses the main window** on every `parse-state` —
extension click parity with `Show`.

WS `add` **and** `takeover` both become `WsCmd::Add` → window shown → `from_send`.
Nothing ever auto-downloads; the UI Download button calls `parse_confirm`.

---

## 4. Job state machine

`job.rs`: `ST_QUEUED=1, ST_RUNNING=2, ST_PAUSED=3, ST_DONE=4, ST_ERROR=5`.

- `Engine::start` only accepts QUEUED|PAUSED → RUNNING; workers end in
  DONE/ERROR/PAUSED (pause flag) or **QUEUED** (stop keeps parts, resume later).
- Boot restore (`db.rs::load_into`): persisted `state 2 → 3 (PAUSED)`, `0 → 1`;
  **nothing auto-starts**. Segment positions restore exactly (`start,end,pos,done`).
- Job `kind`: `"" / "range"` = classic multi-segment HTTP, `"hls"`, `"ytdlp"`.
  `stage`: `"" | "downloading" | "merging"` (merging = ffmpeg concat).
- Job ids: `uuid()` = time-based uppercase hex (`{:04X}{:04X}{:04X}{:08X}`).
- yt-dlp jobs have **no extension in `name` until the merge finishes** — the UI
  splits name/ext heuristically and `open_file` may fail → fall back to
  `open_folder`.

---

## 5. Contracts (exact)

### 5.1 Tauri commands (`opdm-app/src/main.rs`, all 18)

| Command | Args (camelCase where noted) | Returns / effect |
|---|---|---|
| `add_download` | `url, referer?, filename?` | fills the **parse slot** (never queues); returns `"parse"` |
| `list_jobs` | – | array of `{id,url,name,folder,state,done,total,speed,error,kind,stage}` |
| `job_details` | `id` | `Option<Value>`: list row + `referer`, `cookiesSent`, `segs:[{idx,frac,done}]` (range only), `hls:{total,done}` (hls only, counted from `seg{i}.part` files). **async** — body runs on the blocking pool (`job_details_impl`) |
| `pause_job` / `resume_job` / `stop_job` | `id` | – |
| `remove_job` | `id, delFiles` | – |
| `open_folder` | `id: Option<String>` | no id → the download dir |
| `open_file` | `id` | may fail for yt-dlp jobs (no ext yet) |
| `get_settings` | – | `{port, max_segments, download_dir, user_agent, integrate_takeover, ytdlp_channel, auto_download}` — **snake_case** |
| `save_settings` | `port, maxSegments, downloadDir, userAgent, integrateTakeover, autoDownload` — **all 6 required** (`autoDownload` is `Option<bool>` on the Rust side, so the header auto-download toggle can persist just the flag with the same 5 mandatory values) | port ignored when `0`; segments clamped 1–16; create_dir_all |
| `yt_status` | – | `{tools:[{tool,installed,runnable,version,path,source,is_managed,can_update}], channel}` — **async** (blocking pool; the probes spawn binaries); **parallel + cached** (`TOOL_CACHE`, invalidated by `invalidate_tool_cache()` on install start/end); each probe (`verify_executable`) is bounded to **15 s** and a **timeout is never cached** (`ProbeFailure::Timeout`) — the next `yt_status` retries, so cold-start slowness can't pin a false "not runnable". Measured cold starts: yt-dlp ~4 s (native path), ~10 s worst case — never call the unbounded `.output()` pattern again |

**⚠️ Sync commands run on the MAIN thread.** Tauri executes non-async commands on the
main thread — anything that spawns processes, waits, or does disk I/O there stalls
the whole webview event loop (the UI freezes while the renderer still paints).
Heavy commands must be `async fn` + `tauri::async_runtime::spawn_blocking` (see
`yt_status`, `job_details`). Keep it in mind when adding commands.
| `yt_install_tool` | `tool, operation: "install"|"update"` | async; progress rides `tool-update` |
| `set_ytdlp_channel` | `channel` | stable\|nightly\|master, else Err |
| `parse_state` | – | `{seq, payload: ParsePayload\|null}` |
| `parse_clear` | – | acks/clears the slot |
| `parse_confirm` | `url, kind, filename?, fmt?, referer?, cookies?` | job id (string); clears slot first; kind `"ytdlp"` → `queue_ytdlp(fmtsel=fmt, folder=None)` else `queue()` |
| `yt_log` | `id` | `Option<String>` — yt-dlp subprocess log of that job |

### 5.2 Events (webview)

| Event | Payload | Notes |
|---|---|---|
| `job-update` | `{type:"progress", id, done, total, speed}` or `{type:"state", id, state, name?, error?}` | state events for **unknown ids must be ignored** — the 1.5 s poll adds the row |
| `parse-state` | ParsePayload (below); an ack is `payload=null` with a bumped `seq` | also raises the window; UI keeps the **highest seq** |
| `tool-update` | `{tool, operation?, stage:"downloading"\|"installing"\|"complete"\|"error", percent?, error?, downloaded?, total?}` | `ffprobe` events map to the `ffmpeg` card in the UI |
| `dl-log` | `{id, line}` — **NOT EMITTED anywhere today.** The frontend listens but the backend never sends it (the migration doc lists it as the 4th event). yt-dlp logs are hydrated via the `yt_log` command instead. Implement it if you add live log streaming. |

### 5.3 Parse slot payload (ytdlp.rs `parse_base` + variants)

```jsonc
{ "kind": "ytdlp" | "classic",
  "status": "parsing" | "ready" | "error",
  "url": "", "filename": "", "folder": "<download_dir>",
  "cookies": string|null, "referer": string|null,
  "probe": null | {"totalBytes": n, "type": "...", "disposition": "..."},  // classic only, arrives a beat later
  // ytdlp + ready only:
  "title": "", "videoId": "", "duration": n, "uploader": "", "thumbnail": "",
  "rows": [ {"label":"1080p · mp4","size":n,"approx":bool,
             "note":"best"|"muxed"|"video"|"audio","v":"137","a":"140"} ], // v/a optional
  "error": "" }
```

**`payload.url` is the card identity** (batch feature): every ytdlp variant
(`parsing` / `ready` / `error`) stamps the url **as the user gave it** — never
the normalized form and never yt-dlp's canonical output. `yt_parse` used to
leave the `parsing`/`error` payload's `url` empty and set `ready` to the
normalized `-J` result, so the Home section's url-matched routing spawned a phantom
"Analyzing" card for every YouTube send (plus a second one when the canonical
url differed, e.g. `youtu.be/…` or extension page urls with playlist params).
`normalize_watch_url` stays internal (it only shapes the `-J` call);
`parse_confirm` queues whatever url the payload carries — yt-dlp resolves any
form. **Queue-time guard:** `queue_ytdlp` re-normalizes the url before creating
the job and `download_args` adds `--no-playlist`, so a Mix/Radio context
(`list=RD-…` / `start_radio=1`) can never reach yt-dlp and make it expand the
whole endless autoplay playlist (that died on Windows with
`OSError: [Errno 22] Invalid argument`). `routeParse` also falls back to
`videoId` matching for the same video
re-sent in a different url shape, and ignores payloads with an empty `url`.

`fmt` sent back by `parse_confirm` (`rowFmt` in the adapter): `best → ""`,
`audio → a`, `video → "v+bestaudio"` (or `"v+a"`), `muxed → v`. `""` = yt-dlp default.

YouTube detection (`ytdlp::youtube_id`) routes watch/youtu.be/shorts/embed URLs to
the yt-dlp pipeline; everything else is classic (instant entry + background HEAD
probe that fills `probe`).

**yt-dlp process-tree kill (§ winjob)**: the official yt-dlp.exe is a PyInstaller
onefile build — it spawns a SECOND yt-dlp.exe (the extracted worker) that does
the real work. `child.kill()` on the process we spawned kills only the
bootloader; the worker survives orphaned and the download keeps running
(this was the "pause/delete does not stop the download" bug, proven live via
WebView2 CDP: two PIDs, 8 MB bootloader + 80 MB worker). Fix
(`crates/opdm-core/src/winjob.rs`): every spawned yt-dlp child (download AND
`-J` parse) is assigned to a Windows **Job Object** with
`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`; pause/cancel → `TerminateJobObject`
(bootloader + worker + ffmpeg all die). The kill-on-close also takes every
tree down when OpenDM itself dies — a force-killed app leaves zero orphans
(proven: `taskkill /IM OpenDM.exe /F` → yt-dlp gone ≤ 2 s).

**App exit (tray Exit)**: `RunEvent::ExitRequested` with `code: Some` runs
`Engine::shutdown()` first — pause every running job (their watch loops kill
the trees via the job object), 600 ms grace, force any straggler into
ST_PAUSED (QUEUED would auto-start on the next launch!), persist, clear the
parse slot. The flags stay SET for stragglers: resetting them sends a late
coordinator into the error branch (success=false → ST_ERROR). Window X only
hides to tray — downloads intentionally continue there.

### 5.4 `OpenDM.json` (Settings, serde defaults — old installs stay valid)

`tauri.conf.json` deliberately has NO `version` field: Tauri falls back to the
crate's Cargo version (`opdm-app` → workspace `Cargo.toml`), so the About page
(`getVersion()`) and the diag log (`env!("CARGO_PKG_VERSION")`) share ONE
source of truth. Do not re-add it — that baked a second hardcoded "1.0.0"
that could drift from the Cargo version on a bump.

`port` (u16, 9100) · `max_segments` (usize, 8) · `download_dir` (OS Downloads,
OneDrive-aware via `dirs::download_dir()`; auto-migrates away from the old
in-app default) · `user_agent` (Chrome 126 UA string) · `integrate_takeover`
(true) · `ytdlp_channel` ("stable").

### 5.5 `jobs.json` (`db.rs::DbJob`)

`id, url, referer, cookies (plaintext — Fix 2 pending), name, folder, state,
done, total, segs:[{start,end,pos,done}], kind ("":"classic"|"ytdlp"), fmtsel`.
Written pretty by `Engine::persist()` on queue/start/stop/finish/error + boot.

### 5.6 WebSocket server (`wssrv.rs`, `127.0.0.1:<port>`)

- Subprotocol `plugin.v3.opendm.local` (echoed if offered).
- Handshake: any `GET` + `Upgrade: websocket` + `Sec-WebSocket-Key`. Query string
  (`?cid=…&rnd=…`) ignored. **No Origin/Host check today** — any local page can
  connect (see §10 Security).
- Ops: `ping`, `add`, `takeover`, `show`; one JSON reply per text message;
  32 MB frame cap; client masking supported.
- Ping reply is hard-coded `{"ok":true,"app":"OpenDM","version":"1.7.0"}` —
  inconsistent with the real version (1.0.0) → TODO **B7**. Don't "fix" by
  bumping Cargo; wire `env!("CARGO_PKG_VERSION")` instead.

### 5.7 Native-messaging host (`opdm-host`)

stdin/stdout length-prefixed (u32 **LE**) JSON, ≤4 MB. `add|takeover` (url must be
http/https/ftp) forwarded verbatim; `ping|show` forwarded as `{"op":…}`; other ops
rejected. Each message = one TCP connection to `ws://127.0.0.1:9100` (`--port=`
arg supported). **It sends no `Origin` header** — any future Origin check must
still allow missing-origin local clients.

---

## 6. Engine internals (what each kind does)

- **range**: segments planned from Content-Length (`max_segments`, 1–16),
  per-segment `start,end,pos,done` → resumable byte ranges; final validated by
  `validate_final` (guards against HTML-error-page "downloads").
- **hls**: `meta.json` (segment plan) + `seg{i}.part` files in `parts_dir()`;
  AES-128 decrypt (aes/cbc); merge via ffmpeg when needed.
- **ytdlp**: subprocess (`-f fmtsel`, managed ffmpeg/deno paths), log captured for
  `yt_log`, then merge stage. yt-dlp runs from `tools/`, channel selects the
  release asset (stable/nightly/master from GitHub; ffmpeg+ffprobe from
  eugeneware/ffmpeg-static — installing `ffmpeg` fetches **both** binaries;
  Deno from denoland/deno releases zip). Tools install into `<app_dir>/tools/`.

---

## 7. Browser extension (`extension/`)

- **Identity**: MV3, `key` field pins the ID = SHA-256(DER SPKI)[:16] hex digits
  mapped 0-9a-f→a-p → **`ojkooabcagmjbkllfemmfgaehhhcjhcg`** (= `ext_id.txt`).
  To rotate: new key → repack → update `ext_id.txt` → `./deploy.sh` (the NM
  manifest is rewritten when the id differs). Registry keys already point at the
  deployed JSON path, so no registry change is needed on rotation.
- **Channels**: WebSocket primary (`ws://127.0.0.1:9100/?cid=<extid8>&rnd=…`,
  reconnect backoff ≤8 s), native messaging `app.opendm.host` as fallback.
  Replies are ignored (fire-and-forget).
- **`addDownload`**: schemes http/https/ftp only; harvests cookies via
  `chrome.cookies` (name=value pairs) and sends `{op, url, referer, filename,
  cookies}`; `op` is `add` or `takeover` (both = `WsCmd::Add` in the backend).
- **Media**: `webRequest` sniffing classifies URLs (hls/dash/seg/file; YouTube
  `videoplayback` allowed but `sabr=1` URLs excluded — they need a protobuf POST);
  per-tab candidate map (15 min prune, ≤40). HLS master playlists are fetched
  (`probeHls`, credentials included) and the content script shows an IDM-style
  quality menu; media playlists are sent directly. YouTube pages: only the page
  URL is sent (app runs yt-dlp).
- **Takeover**: `downloads.onCreated` → skip `text/html` → `add` to app →
  `chrome.downloads.cancel` + `erase`.
- **Config** `chrome.storage.local`: `{port:9100, takeover:true, enabled:true}` —
  **independent of the app's `integrate_takeover` setting** (that setting is
  stored by the app but the WS sink does not consult it). Toolbar icon toggles
  `enabled` (badge "off"); content script hides its floating buttons too.
- **Filename**: page-title → name (`titleToName`: strips brand/noise tails,
  Windows-illegal chars, ≤120 chars) for HLS/player URLs; URL basename otherwise.

---

## 8. Frontend (`crates/opdm-app/webui`)

- **Structure**: `main.tsx` (createHashRouter — safe on the custom protocol),
  `App.tsx` (boot + `batchAdded` watcher → bell popup + header paste box → `addLinks`),
  pages
  `Home` (downloads list + `DetailsPanel` in resizable panels, with the
  **bell popup** (`components/BatchPopup.tsx`, formerly the `NewDownload`
  page) — one tab per link under the header bell (badge = tab count), cards
  mirror the parse slot via `routeParse`, see below), `Settings` (tools/general/downloads/network/
  browser/about; output+plugins hidden). `lib/backend.ts` = raw contract types +
  mappers (`mapJob`, `mapSettings`, `mapTool` [4 tools → 3 cards, ffprobe merged
  into ffmpeg], `detailSegments`, `rowFmt`, `fullName`, `host`). `lib/tauri.ts` = the
  single bridge (mock fallback when `!isTauri`). `store/useStore.ts` = zustand.
- **Home compact view**: a `Compact` switch (right end of the select-all header
  line, next to "Delete selected") toggles dense rows — `py-1 text-xs`, url
  subtitle hidden, folder button `size-7`; the 6-col grid (`cols`) and column
  header stay shared so rows keep aligning in both modes. Preference lives in
  the zustand store (`compactHome`) and IS persisted in `opendm-ui` (pure UI
  pref, top-level key — never inside Rust-owned `settings`, §4.1).
- **Bell popup tabs = batch list (STEP2, formerly the New page)**: cards live in `store.batch`
  (`BatchItem`: status waiting/parsing/ready/starting/started/error, `info`
  payload snapshot, `name`, `fmt` = selected row INDEX as string, `deadline`).
  - `addLinks(text)` splits on spaces/commas/newlines, dedupes, appends waiting
    cards, then `pump()`.
  - While analyzing, a card is already populated: the thumbnail is derived from
    the YouTube video id (`i.ytimg.com/vi/<id>/mqdefault.jpg`, onError → icon)
    and the title falls back to the url — the real title/thumbnail arrive with
    the payload and take over.
  - `pump()` = sequential analysis through the **single sticky parse slot**: no-op
    while any card is `parsing`/`starting`; otherwise the OLDEST waiting card
    goes `parsing` (FIFO queue — display is newest-first, see below) →`add_download`. Results arrive via `parse-state` events and the
    1 s poll → `applyParse` → `routeParse` **matches payloads by `payload.url`**:
    no card → create one (extension sends; boot passes `{navigate:false}` so a
    leftover slot never yanks); parsing card → fresh ready (countdown starts if
    auto is on); ready card → **probe merge keeps `fmt` + deadline** (classic
    links emit a second payload when the HEAD probe lands; user-edited names are
    kept via `nameDirty`); error card → revives on a late success.
  - Auto-download countdowns are **deadline-based** (`Date.now()+5000` on the
    card, never tick counts) so they stay correct while the window is hidden;
    a module-level `setInterval(tickBatch, 200)` fires due deadlines into
    `startItem` and watchdogs cards stuck `parsing` > 90 s (slot replaced by an
    extension send — a late success still revives them). Per-card countdown UI
    re-renders on a 100 ms local tick; card edits (`fmt`/`name`) cancel ONLY
    that card (`deadline: null`); `removeItem` of a parsing card cancels the
    parse and guards the url+videoId in `recentlyRemoved` (120 s) so its late
    payload can't resurrect the card.
  - **Download closes the tab**: `startItem` success removes the card from the
    batch (+ guard) — the job lives on in the Home list (Pause/Resume via
    `DetailsPanel`). Tabs therefore only hold not-yet-started links
    (waiting/parsing/ready/error); the bell badge = tab count. (Previously
    started cards stayed and owned their job — removed with the popup model.)
  - Auto quality = `lib/autoFormat.ts` `pickAutoRow`: **1080p or the closest
    lower, never audio-only** (row labels look like `1080p — video only…`;
    regex `(\d{3,4})p|x(\d{3,4})\b`; fallback first video row, then best row).
  - `setAuto(v)` persists ONLY the flag (`getRawSettings()` → `saveSettings`
    with `autoDownload: v`, never the dirty Settings draft) and starts/stops
    countdowns on ready cards. The same setting is a Settings → Downloads row
    (draft path, included in the save-snapshot `pickSaved`).
  - Details collapse animates `grid-rows-[0fr]`→`[1fr]` + `min-h-0
    overflow-hidden` (never slide-in inside `.scroll-y`). Save-to is read-only
    until backend addition B1 (`CAP.saveToFolder`).
- **Boot order matters**: register the 4 event listeners **first**, then fetch
  (`Promise.all` of list_jobs/get_settings/parse_state — **deliberately without
  `yt_status`**, which spawns managed binaries; tools are patched in async via
  `api.tools()` after `ready`). Reverse order loses events. StrictMode-safe
  (single-flight `booting` promise). While `!ready`, `App.tsx` renders a
  fade+pulse `BootSkeleton` (mimics the Home rows; **no `slide-in-from-*`**).
- **Newest-first lists (§8)**: Home rows and batch cards display newest-**added**
  first. Downloads sort by `createdAt` (`refreshJobs` reconcile + boot); the
  backend `list_jobs` is insertion-ordered (oldest first), so boot seeds
  `createdAt` 1 s apart via `mapJob`'s `bootIndex` (keeps restart order stable
  and the Details "Added" timestamp plausible). Rows never reshuffle on
  progress events — only a NEW download takes the top. Batch cards are
  **prepended** (`addLinks` reverses a multi-paste so the last link lands
  topmost; `routeParse` prepends extension cards), while the analysis queue
  itself stays FIFO — `pump` scans the newest-first array from the END.
- **Idle-poll skip**: `refreshJobs` keeps the raw `list_jobs` JSON and returns
  early when it is unchanged (`lastJobsJson`) — an all-completed list produces
  zero re-renders from the 1.5 s poll. Any change (progress byte, state, add,
  remove) makes the JSON differ and the reconcile runs.
- **Polling** (all `document.hidden`-gated): 1.5 s `list_jobs` reconcile, 1 s
  `parse_state` catch-up, 600 ms `job_details` for the selected job only. Events
  only patch existing rows; the poll reconciles adds/removes and keeps the log
  buffers.
- **Persistence**: zustand persist key `opendm-ui` stores ONLY
  `{theme, language}` (localStorage). Everything else is Rust-owned. Theme/language
  never go into `save_settings`.
- **Log ring buffer**: cap 500, keep first 50 + tail, `...` marker (port of the
  old `lib/logs.js`). Hydrate once per job via `api.ytLog`.
- **Capability flags** (`lib/capabilities.ts`, all false today): unsupported
  controls are hidden, **never deleted** — each maps to a backend addition
  (`retry`→B2, `saveToFolder`→B1, `pickFolder`→B4, the B5 settings set,
  `toolRemove/toolCustomPath/toolLatestCheck`→B6, `appUpdate`, `extensionFolder`,
  `plugins`, `cli`, `restoreQueue`). `autoDownload` is NOT gated — it is a real
  backend setting since the batch feature (`cfg.rs auto_download`, header bar +
  Settings → Downloads). Full table in `TODO.md`.
- **Animation rules** (regression guard — scrollbar flicker fix):
  - `html,body,#root { height:100%; overflow:hidden }`; scroll areas use
    `.scroll-y` (`overflow-x:hidden; overflow-y:auto; scrollbar-gutter:stable`).
  - **Never add `slide-in-from-*` inside a `.scroll-y` container** — fade-only
    (`animate-in fade-in`). The only allowed slide-in is "Delete selected" in the
    Home toolbar (doesn't scroll).
  - `overflow-auto` is allowed only in the DetailsPanel log `<pre>` and the
    Settings About code box.
  - Batch tabs render in the header bell modal (`BatchPopup`, centered dialog; backdrop-click/Escape/bell dismisses, last tab closing also closes it); it auto-opens on a fresh card.
- Vite dev server: port **1420** strictPort; in a plain browser everything uses
  mocks (no backend needed). The mock payload deliberately carries 2160p/1440p
  rows above 1080p so `pickAutoRow` (auto quality = 1080p or closest lower) is
  visibly exercised in preview.

---

## 9. Build, deploy, verify

### 9.0 Version discipline (standing rule)

Every modification session bumps the **workspace version** (`[workspace.package]
version` in `Cargo.toml`) **BEFORE the build**, then documents the change in
`CHANGELOG.md`:

- PATCH (1.1.**x**) — bug fixes only
- MINOR (1.**x**.0) — new user-facing features
- MAJOR — breaking changes (format/protocol/setting incompatibilities)

One bump per deploy (a session's whole batch = one version), never per commit.
The version flows automatically to the About page (`getVersion` → Cargo
fallback since `tauri.conf.json` has no `version`), `engine.log`
(`CARGO_PKG_VERSION`) and the exe's ProductVersion — so after a deploy the
About page must show the NEW version (verify it like a checksum).

### 9.1 Build order (a classic failure source)

1. `cd crates/opdm-app/webui && npm ci && npm run build` — **the frontend must be
   built BEFORE the Rust build**: assets are embedded at compile time via
   `tauri.conf.json → frontendDist: "webui/dist"`, and there is **no `devUrl`**,
   so a stale/missing `dist/` ships a stale/blank UI.
2. `cargo build --release --target x86_64-pc-windows-gnu` (mingw linker from
   `.cargo/config.toml`) **only when shipping**. For local runs use the fast
   dev build in §9.2. `tauri` has no custom-protocol feature toggling here.
3. `capabilities/default.json` (`windows:["main"]`, `permissions:["core:default"]`)
   is **required**: without it the compiled `capabilities.json` is `{}` and
   `plugin:event|listen` is denied — the frontend awaits its listeners in `boot()`
   → boot rejects → **blank page with only the header**. Plain app commands never
   needed permissions; core plugins do. Any new plugin (e.g. dialog for B4) must
   be added to this file.

### 9.2 Fast local run (debug) — DEFAULT for "launch / run the app"

**Do not rebuild release or deploy just to see the app.** A release build
(LTO + strip) takes minutes; the dev target is incremental (only `opdm-app`
recompiles, ~5–7 s) and runs straight from `target/`. This is the loop used by
previous sessions — use it every time unless the task explicitly ships a
release.

```bash
# 0. after ANY frontend change: dist is embedded at compile time (§9.1)
npm run build --prefix crates/opdm-app/webui

# 1. kill the old instance — Windows locks the exe, and the host can linger
/mnt/c/Windows/System32/taskkill.exe /IM OpenDM.exe /F 2>&1
/mnt/c/Windows/System32/taskkill.exe /IM OpenDMMsgHost.exe /F 2>&1

# 2. incremental dev build — NO --release
cargo build -p opdm-app --target x86_64-pc-windows-gnu   # Finished `dev` profile ... in ~6s

# 3. launch: run the exe from the build folder as a BACKGROUND shell
#    (harness: shell tool with background: true, timeout 86400000 = 24h)
./target/x86_64-pc-windows-gnu/debug/OpenDM.exe

# 4. verify (tasklist can lag right after launch; engine.log is authoritative)
powershell.exe -NoProfile -Command "Get-Process -Name OpenDM | Select-Object Id,Path,Responding,MainWindowTitle"
tail -3 target/x86_64-pc-windows-gnu/debug/logs/engine.log   # look for "engine started, vX.Y.Z"
```

Gotchas (all observed, do not rediscover):

- **Use the direct background launch in step 3.** `cmd.exe /c start "" "$EXE"`
  on the `\\wsl.localhost\...` UNC path can hang the shell until its timeout
  kills it (SIGTERM) without ever starting the app — even with stdio redirected.
  `powershell.exe -Command "Start-Process '$EXE'"` on a UNC path fails with
  "operation was canceled by the user". Neither is needed.
- **The app dies with its host shell.** A bare `./OpenDM.exe` under `timeout 8`
  dies when the timeout kills it; a background shell also kills OpenDM when the
  harness times that shell out (SIGTERM) — observed at `timeout 3600000`.
  Use a 24 h timeout and, on a timeout notification, relaunch.
- If the running app came from an installed/release copy
  (`AppData\Local\OpenDM`), kill it first: the single-instance plugin just
  focuses that old window, so you would inspect a stale exe.
- Debug builds have devtools (F12) and write `logs/engine.log`; release builds
  have neither. Use release only to verify production behavior (§9.4).

### 9.3 Deploy (release — only when shipping)

```bash
/mnt/c/Windows/System32/taskkill.exe /IM OpenDM.exe /F   # Windows locks running exes
./deploy.sh            # or ./deploy.sh --no-build to reuse the last artifacts
sha256sum target/x86_64-pc-windows-gnu/release/OpenDM.exe /mnt/c/Users/<user>/OpenDM/OpenDM.exe
```

deploy.sh: copies `OpenDM.exe`, `OpenDMMsgHost.exe`, `WebView2Loader.dll`;
mirrors `extension/` → `<dest>/extension` (rm -rf + cp -r); writes
`OpenDMMsgHost.json` when missing **or when the id in `ext_id.txt` changed**
(greps for `chrome-extension://$EXT_ID/`). Destination
`/mnt/c/Users/<windows-user>/OpenDM` — the username is auto-detected at runtime
(override with `OPENDM_DEST`). Never touches user data.

### 9.4 Verification checklist for any change

- `npx tsc --noEmit` + `npm run build` in webui (must be clean)
- `cargo test -p opdm-core` (10 tests; host-only — the Windows target can't run tests)
- `cargo check --offline --target x86_64-pc-windows-gnu` (slow first time)
- deploy, checksums match, launch, exercise the changed path (**F12 is disabled in
  release builds by design** — console debugging happens in `cargo run` dev builds)
- backend diagnostics: `logs/engine.log` next to the exe (debug builds only —
  release writes nothing; run a debug build if you need the trail)

---

## 10. Known gaps / TODO map (see `TODO.md` too)

| Item | Meaning | Frontend flag |
|---|---|---|
| B1 | `parse_confirm` gains `folder: Option<String>` (both queue fns already take `folder`) | `CAP.saveToFolder` |
| B2 | `retry_job(id)`: state 5 → clear error → QUEUED → start (needs `clear_err` in job.rs) | `CAP.retry` |
| B3 | `job-added`/`job-removed` events → drop list poll to a 10 s safety net | – |
| B4 | tauri-plugin-dialog + capability entry; then real `api.pickFolder/pickFile` | `CAP.pickFolder` |
| B5 | settings fields (`max_concurrent`+semaphore, `speed_limit_kb`, `proxy`, cookies, post-process, `-o` template, notifications, restore-queue, auto-start) — `#[serde(default)]`; consider a struct arg for `save_settings` | the B5 CAPs |
| B6 | `remove_tool`, `set_tool_path`, `check_tool_update` | `toolRemove/toolCustomPath/toolLatestCheck` |
| B7 | single version source (WS ping hard-codes `"1.7.0"`) | – |
| B8 | `created_at` + final name/quality in `job_details`; ship extension as a Tauri resource | `CAP.extensionFolder` |

**Security stream (separate work, in `SECURITY_FIXES.md`, not applied):**
1. WS Origin/Host check — careful: the NM host sends **no Origin** (must stay
   allowed); the extension sends `Origin: chrome-extension://ojkooabcagmjbkllfemmfgaehhhcjhcg`.
2. Stop persisting cookies of finished jobs (`db.rs::persist` keeps them today).
3. App-data-dir migration.

Other facts that look like bugs but aren't (yet): `dl-log` unemitted (§5.2);
`integrate_takeover` stored but unused by the WS sink (§7); extension version
"1.7.0" vs app 1.0.0 (extension is self-versioned); `ui-state.json` leftover.

---

## 11. Gotchas that actually bit (do not rediscover these)

1. Frontend not rebuilt before cargo → stale/blank embedded UI (§9.1).
2. Missing `capabilities/default.json` → blank page, header only (§9.1).
3. Deploy while OpenDM.exe runs → "could not replace … is OpenDM.exe still
   running?" — taskkill first (`deploy.sh` now does this for both exes; note
   **OpenDMMsgHost.exe lingers** while a browser keeps the NM pipe open, killing
   OpenDM.exe alone is not enough).
4. `save_settings` with missing args fails on the Rust side; partial updates don't
   exist — send all five fields from a validated draft (UI has an explicit Save
   bar, never per-keystroke saves).
5. Port change requires an app restart (WS listener bound once at startup) and the
   extension's port is separate `chrome.storage` — changing the app port does NOT
   reconfigure the extension (default 9100).
6. Event ids unknown to the UI are ignored (never upsert from `state` events) —
   the poll adds rows; upserting from events breaks reconciliation.
7. Parse `seq` is monotonic — always drop payloads with `seq <= current`, ack with
   a local bump (`cancelParse`).
8. yt-dlp job names lack extensions until merge; don't "fix" the ext heuristic by
   splitting on the last dot for `kind === 'ytdlp'`.
9. `react-resizable-panels` must stay on ^2 (v4 renamed `PanelGroup`/
   `PanelResizeHandle` → build breaks).
10. lucide-react icons: `Trash2`, `PackageX`, `ArrowUpCircle`, `Combine` etc. all
    exist in the installed version; check before importing new ones.
11. The extension ignores WS/NM replies; don't add request/response semantics on
    the WS channel without updating `background.js` `onmessage`.
12. `probeHls` fetches the page's own `.m3u8` with credentials — that's the design
    (quality menu), not a privacy issue; data stays between the site and the user.
13. Diagnostics live in `logs/engine.log` (Windows side) — **debug builds only**;
    release builds write nothing (§2). To see the trail, run a debug build
    (`cargo run -p opdm-app --target x86_64-pc-windows-gnu`) or re-add the log
    temporarily. Also: release has no F12 devtools (`devtools` feature removed)
    and `withGlobalTauri` is `false` — don't re-enable them without owner request.
14. The frontend uses the npm `@tauri-apps/api` package (`withGlobalTauri` is
    `false` since step 2) — don't switch to `window.__TAURI__`.
15. **Boot freeze (fixed, don't reintroduce):** `yt_status` spawns the 4 managed
    binaries for `--version`. Two layers made it freeze the app on fresh launch:
    (a) boot awaited it, and (b) — the sneaky one — being a **sync command it ran
    on the main thread**, so even after boot stopped awaiting it, the cold-cache
    probe (~seconds with Defender) stalled the event loop right after the list
    appeared. The fix, keep all four: bounded 15 s probes (`verify_executable`),
    parallel probes + `TOOL_CACHE`, a boot fetch that never awaits tools (§8),
    and `yt_status`/`job_details` as **async commands** (see §5.1 warning).
    Corollary: the FIRST cap attempt (3 s) was too tight — yt-dlp is a 17 MB
    PyInstaller one-file exe whose cold start measured **4.2 s** (and ~10 s from
    a UNC path), so it got killed mid-start and the Tools page showed
    "Present but not runnable" for a healthy binary. Timeouts are now never
    cached, and `tool_status` returns `(ToolStatus, timed_out)`.
