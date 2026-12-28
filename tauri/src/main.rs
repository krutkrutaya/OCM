// Liry Code для Windows x64 на Tauri v2: нативное окно WebView2 + Rust-бэкенд.
// Бэкенд: локальный UI-сервер (статика, /_resp, /_preview, /_media, /_events SSE),
// синхронный мост /_rpc (замена window.OCG из Electron/Android), запуск и надзор
// за ядром opencode serve, прокси HTTP/SSE/WebSocket к ядру, файлы и профили.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use base64::Engine as _;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::io::{BufRead, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use tauri::Manager;

// ---------------------------------------------------------------- утилиты

fn now_ms() -> u128 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0)
}

fn b64(data: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(data)
}

/// Рекурсивное копирование каталога (миграция данных ядра из рабочей папки в state/).
/// Убивает осиротевшие ядра opencode от прошлых запусков Liry Code (после принудительного
/// закрытия приложения они остаются жить и держат файлы в /root — мешают миграции и уборке).
fn kill_stale_cores() {
    let ps = "Get-CimInstance Win32_Process -Filter \"Name='opencode.exe'\" | Where-Object { $_.ExecutablePath -like '*Liry Code*' -or $_.CommandLine -like '*Liry Code*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }";
    let _ = quiet("powershell").args(["-NoProfile", "-NonInteractive", "-Command", ps])
        .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status();
}

fn copy_dir_all(src: &Path, dst: &Path) -> std::io::Result<()> {
    fs::create_dir_all(dst)?;
    for entry in fs::read_dir(src)? {
        let e = entry?;
        let to = dst.join(e.file_name());
        if e.file_type()?.is_dir() { copy_dir_all(&e.path(), &to)?; }
        else { fs::copy(e.path(), to)?; }
    }
    Ok(())
}

/// Запуск без мелькающего чёрного окна консоли (CREATE_NO_WINDOW).
fn quiet(program: impl AsRef<std::ffi::OsStr>) -> Command {
    let mut c = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x08000000);
    }
    c
}

// ---------------------------------------------------------------- состояние

struct Prefs {
    file: PathBuf,
    data: serde_json::Map<String, Value>,
}

impl Prefs {
    fn load(dir: &Path) -> Prefs {
        let file = dir.join("prefs.json");
        let data = fs::read_to_string(&file).ok()
            .and_then(|s| serde_json::from_str::<Value>(&s).ok())
            .and_then(|v| v.as_object().cloned())
            .unwrap_or_default();
        Prefs { file, data }
    }
    fn save(&self) {
        if let Ok(s) = serde_json::to_string_pretty(&Value::Object(self.data.clone())) {
            let _ = fs::write(&self.file, s);
        }
    }
    fn get(&self, k: &str) -> String {
        self.data.get(k).map(|v| match v {
            Value::String(s) => s.clone(),
            other => other.to_string(),
        }).unwrap_or_default()
    }
    fn put(&mut self, k: &str, v: impl Into<Value>) {
        self.data.insert(k.to_string(), v.into());
        self.save();
    }
    fn flag(&self, k: &str, d: bool) -> bool {
        self.data.get(&format!("flag:{}", k)).and_then(|v| v.as_bool()).unwrap_or(d)
    }
    fn put_flag(&mut self, k: &str, v: bool) {
        self.data.insert(format!("flag:{}", k), Value::Bool(v));
        self.save();
    }
}

struct CoreState {
    child: Option<Child>,
    port: u16,
    password: String,
    ready: bool,
    error: Option<String>,
    running: bool,
}

struct TtsState {
    gen: u64,
    selected: String,
    last_id: u64,
}

struct App {
    data_dir: PathBuf,
    ui_dir: PathBuf,
    core_exe: PathBuf,
    prefs: Mutex<Prefs>,
    core: Mutex<CoreState>,
    subs: Mutex<Vec<Sender<String>>>,
    rpc_key: Mutex<String>,
    win: Mutex<Option<tauri::WebviewWindow>>,
    handle: Mutex<Option<tauri::AppHandle>>,
    tts: Mutex<TtsState>,
    vc: std::sync::atomic::AtomicBool,
    lm: Mutex<Option<Child>>,
    lm_gen: std::sync::atomic::AtomicU64,
    asr: Mutex<AsrState>,
    sse_gen: std::sync::atomic::AtomicU64,
}

type WsMap = Mutex<HashMap<String, Sender<tungstenite::Message>>>;
fn ws_map() -> &'static WsMap {
    static X: std::sync::OnceLock<WsMap> = std::sync::OnceLock::new();
    X.get_or_init(|| Mutex::new(HashMap::new()))
}

impl App {
    fn uid(&self) -> String {
        let mut p = self.prefs.lock().unwrap_or_else(|e| e.into_inner());
        let u = p.get("uid");
        if !u.is_empty() { return u; }
        let hex = |n: usize| -> String {
            (0..n).map(|_| format!("{:02x}", rand::random::<u8>())).collect()
        };
        let uid = format!("g{}", &hex(5));
        let email = format!("guest-{}@device.local", hex(4));
        let chars: Vec<char> = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789".chars().collect();
        let nick: String = (0..4).map(|_| chars[rand::random::<usize>() % chars.len()]).collect();
        let pwchars: Vec<char> = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789".chars().collect();
        let pw: String = (0..16).map(|_| pwchars[rand::random::<usize>() % pwchars.len()]).collect();
        let name = format!("Гость-{}", nick);
        p.put("uid", uid.clone());
        p.put("email", email.clone());
        p.put("name", name.clone());
        p.put("guestpw", pw);
        p.put("guest", "1");
        p.put("guestuid", uid.clone());
        p.put("guestemail", email);
        p.put("guestname", name);
        uid
    }

    fn user_dir(&self, uid: &str) -> PathBuf { self.data_dir.join("users").join(uid) }
    fn home(&self, uid: &str) -> PathBuf { self.user_dir(uid).join("home") }
    fn files_dir(&self, uid: &str) -> PathBuf { self.user_dir(uid).join("files") }
    fn cache_dir(&self, uid: &str) -> PathBuf { self.user_dir(uid).join("cache") }

    /// Гость → реальный путь (порт Runtime.hostPath).
    fn host_path(&self, uid: &str, guest: &str) -> PathBuf {
        let g = guest.replace('\\', "/");
        let g = if g.starts_with('/') { g } else { format!("/{}", g) };
        let state = self.user_dir(uid).join("state");
        // совместимость: XDG-пути внутри /root теперь живут в state/ — ядро читает конфиг и auth оттуда
        for (old, new) in [
            ("/root/.local/share/opencode", state.join("data").join("opencode")),
            ("/root/.config/opencode", state.join("config").join("opencode")),
            ("/root/.cache/opencode", state.join("cache").join("opencode")),
        ] {
            if g == old || g.starts_with(&format!("{}/", old)) {
                let rel = g.trim_start_matches(old).trim_start_matches('/');
                return new.join(rel);
            }
        }
        if g == "/root" || g.starts_with("/root/") {
            let rel = g.trim_start_matches("/root").trim_start_matches('/');
            return self.home(uid).join(rel);
        }
        let user_home = dirs_home();
        if g == "/sdcard" || g.starts_with("/sdcard/") {
            return user_home.join(g.trim_start_matches("/sdcard").trim_start_matches('/'));
        }
        if g == "/storage/emulated/0" || g.starts_with("/storage/emulated/0/") {
            return user_home.join(g.trim_start_matches("/storage/emulated/0").trim_start_matches('/'));
        }
        self.user_dir(uid).join("rootfs").join(g.trim_start_matches('/'))
    }

    fn resolve_any(&self, uid: &str, p: &str) -> PathBuf {
        let b = p.as_bytes();
        if b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && (b[2] == b'\\' || b[2] == b'/') {
            return PathBuf::from(p);
        }
        self.host_path(uid, p)
    }

    fn emit(&self, name: &str, data: Value) {
        let line = format!("data: {}\n\n", json!({"name": name, "data": data}));
        let mut subs = self.subs.lock().unwrap_or_else(|e| e.into_inner());
        subs.retain(|tx| tx.send(line.clone()).is_ok());
    }

    fn core_auth(&self) -> String {
        let c = self.core.lock().unwrap_or_else(|e| e.into_inner());
        format!("Basic {}", b64(format!("opencode:{}", c.password).as_bytes()))
    }
}

fn dirs_home() -> PathBuf {
    std::env::var_os("USERPROFILE").map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(PathBuf::from))
        .unwrap_or_else(|| PathBuf::from("."))
}

fn resources_dir() -> PathBuf {
    let exe = std::env::current_exe().unwrap_or_default();
    let dir = exe.parent().map(|p| p.to_path_buf()).unwrap_or_default();
    for cand in [dir.join("resources"), dir.clone(), dir.join("..").join("resources")] {
        if cand.join("ui").exists() { return cand; }
    }
    // dev-запуск из репозитория: tauri/target/debug/liry-code-pc.exe
    let repo = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..");
    let ui = repo.join("app").join("src").join("main").join("assets").join("ui");
    if dir.join("ui").exists() { return dir; }
    let _ = ui;
    dir
}

fn pick_free_port() -> u16 {
    std::net::TcpListener::bind("127.0.0.1:0").ok()
        .and_then(|l| l.local_addr().ok()).map(|a| a.port()).unwrap_or(0)
}

fn port_free(p: u16) -> bool {
    std::net::TcpListener::bind(("127.0.0.1", p)).is_ok()
}

// ---------------------------------------------------------------- ядро opencode

fn start_server(app: Arc<App>, uid: String) {
    {
        let mut c = app.core.lock().unwrap_or_else(|e| e.into_inner());
        if c.running { return; }
        c.running = true;
        c.error = None;
        c.ready = false;
    }
    thread::spawn(move || {
        kill_stale_cores();
        let mut attempt = 0;
        while attempt < 4 {
            stop_active_server(&app);
            let (port, password) = {
                let mut p = app.prefs.lock().unwrap_or_else(|e| e.into_inner());
                let saved: u16 = p.get("port").parse().unwrap_or(0);
                let port = if saved != 0 && port_free(saved) { saved } else { let np = pick_free_port(); p.put("port", np.to_string()); np };
                let mut pw = p.get("pw");
                if pw.is_empty() { pw = (0..48).map(|_| format!("{:02x}", rand::random::<u8>())).collect(); p.put("pw", pw.clone()); }
                (port, pw)
            };
            {
                let mut c = app.core.lock().unwrap_or_else(|e| e.into_inner());
                c.port = port; c.password = password.clone(); c.ready = false; c.error = None;
            }
            let home = app.home(&uid);
            // Состояние ядра (конфиг, данные, кэш, tmp) живёт рядом с home, а не внутри рабочей папки:
            // иначе в иерархии /root видны .cache/.config/.local/npm-cache/tmp и они тормозят обход файлов.
            let state = app.user_dir(&uid).join("state");
            let _ = fs::create_dir_all(&state);
            for d in ["config", "data", "cache", "tmp"] { let _ = fs::create_dir_all(state.join(d)); }
            // переносим накопленные данные (сессии, auth, конфиг) из старого места:
            // копируем рекурсивно (rename на Windows часто не проходит из-за открытых файлов),
            // и только потом убираем старые папки из рабочей директории /root
            let old_data = home.join(".local").join("share").join("opencode");
            let new_data = state.join("data").join("opencode");
            if old_data.exists() && !new_data.join("opencode.db").exists() {
                let _ = copy_dir_all(&old_data, &new_data);
            }
            let old_cfg = home.join(".config").join("opencode");
            let new_cfg = state.join("config").join("opencode");
            if old_cfg.exists() && !new_cfg.exists() {
                let _ = copy_dir_all(&old_cfg, &new_cfg);
            }
            for d in [".local", ".config", ".cache", "npm-cache", "tmp"] {
                let p = home.join(d);
                if p.exists() { let _ = fs::remove_dir_all(&p); }
            }
            let _ = fs::create_dir_all(home.join("bin"));
            ensure_defaults(&app, &uid);
            let log_path = app.files_dir(&uid).join("server.log");
            let _ = fs::create_dir_all(log_path.parent().unwrap());
            let log = fs::File::create(&log_path).ok();
            let child = quiet(core_path_of(&app))
                .arg("serve").arg("--hostname").arg("127.0.0.1").arg("--port").arg(port.to_string())
                .current_dir(&home)
                .env_clear()
                .env("SYSTEMROOT", std::env::var("SYSTEMROOT").unwrap_or_default())
                .env("PATH", format!("{};{}", home.join("bin").display(), std::env::var("PATH").unwrap_or_default()))
                .env("HOME", &home)
                .env("USERPROFILE", &home)
                .env("XDG_CONFIG_HOME", state.join("config"))
                .env("XDG_DATA_HOME", state.join("data"))
                .env("XDG_CACHE_HOME", state.join("cache"))
                .env("TMP", state.join("tmp"))
                .env("TEMP", state.join("tmp"))
                .env("OPENCODE_SERVER_USERNAME", "opencode")
                .env("OPENCODE_SERVER_PASSWORD", &password)
                .env("OPENCODE_DISABLE_AUTOUPDATE", "1")
                .env("OPENCODE_DISABLE_PRUNE", "1")
                .env("DISABLE_TELEMETRY", "1")
                .env("DO_NOT_TRACK", "1")
                .stdout(match log.as_ref().and_then(|f| f.try_clone().ok()) { Some(f) => Stdio::from(f), None => Stdio::null() })
                .stderr(Stdio::null())
                .stdin(Stdio::null())
                .spawn();
            let child = match child {
                Ok(c) => c,
                Err(e) => { set_error(&app, format!("Не удалось запустить ядро: {}", e)); break; }
            };
            app.core.lock().unwrap_or_else(|e| e.into_inner()).child = Some(child);
            let ok = wait_ready(&app, port, &password, Duration::from_secs(180));
            if ok {
                app.core.lock().unwrap_or_else(|e| e.into_inner()).ready = true;
                app.emit("server", json!({"ready": true}));
                app.emit("ready", json!({}));
                loop {
                    thread::sleep(Duration::from_millis(800));
                    let exited = { app.core.lock().unwrap_or_else(|e| e.into_inner()).child.as_mut().map(|c| c.try_wait().ok().flatten().is_some()).unwrap_or(true) };
                    if exited { break; }
                }
                app.core.lock().unwrap_or_else(|e| e.into_inner()).ready = false;
                app.emit("server", json!({"ready": false}));
                attempt = 0;
            } else {
                let err = app.core.lock().unwrap_or_else(|e| e.into_inner()).error.clone();
                if err.is_none() { set_error(&app, "Ядро не ответило за отведённое время".into()); }
                stop_active_server(&app);
                attempt += 1;
            }
        }
        let mut c = app.core.lock().unwrap_or_else(|e| e.into_inner());
        c.running = false;
        if !c.ready && c.error.is_none() { c.error = Some("Не удалось запустить сервер".into()); }
        let err = c.error.clone();
        drop(c);
        if let Some(e) = err { app.emit("boot", json!({"error": e})); }
    });
}

fn set_error(app: &App, msg: String) {
    app.core.lock().unwrap_or_else(|e| e.into_inner()).error = Some(msg);
    app.emit("boot", json!({"error": app.core.lock().unwrap_or_else(|e| e.into_inner()).error.clone().unwrap_or_default()}));
}

fn stop_active_server(app: &App) {
    let child = { app.core.lock().unwrap_or_else(|e| e.into_inner()).child.take() };
    if let Some(mut c) = child {
        let _ = c.kill();
        let _ = c.wait();
    }
}

fn wait_ready(app: &App, port: u16, password: &str, timeout: Duration) -> bool {
    let auth = format!("Basic {}", b64(format!("opencode:{}", password).as_bytes()));
    let t0 = Instant::now();
    while t0.elapsed() < timeout {
        let exited = { app.core.lock().unwrap_or_else(|e| e.into_inner()).child.as_mut().map(|c| c.try_wait().ok().flatten().is_some()).unwrap_or(true) };
        if exited { return false; }
        let url = format!("http://127.0.0.1:{}/global/health", port);
        if let Ok(r) = ureq::get(&url).set("Authorization", &auth).timeout(Duration::from_millis(1500)).call() {
            let code = r.status();
            if code >= 200 && code < 500 { return true; }
        } else if let ureq::Error::Status(code, _) = ureq::get(&url).set("Authorization", &auth).timeout(Duration::from_millis(1500)).call().unwrap_err() {
            if code >= 200 && code < 500 { return true; }
        }
        thread::sleep(Duration::from_millis(500));
    }
    false
}

/// Мини-порт ensureDefaults: AGENTS.md, skills, команды, агенты Лири.
fn ensure_defaults(app: &App, uid: &str) {
    let home = app.home(uid);
    let cfg = app.user_dir(uid).join("state").join("config").join("opencode");
    let _ = fs::create_dir_all(cfg.join("skills").join("open-app"));
    let _ = fs::create_dir_all(cfg.join("commands"));
    let _ = fs::create_dir_all(home.join("bin"));
    let _ = fs::write(home.join("bin").join("openapp.cmd"),
        "@echo off\r\nif \"%~1\"==\"\" exit /b 1\r\n> \"%USERPROFILE%\\.openapp\" echo %*\r\necho Opening %* ...\r\n");
    let _ = fs::write(home.join("bin").join("openpreview.cmd"),
        "@echo off\r\nif \"%~1\"==\"\" (set TARGET=.) else (set TARGET=%~1)\r\n> \"%USERPROFILE%\\.openpreview\" echo %TARGET%\r\n");
    let agents_md = "# Liry Code Environment & Instructions (v2.3.1)\n\nYou are running inside **Liry Code** directly on Windows (x86-64).\nThe agent core, terminal and tools run natively.\n\n## 1. Environment & Architecture\n- Platform: native Windows x64, Windows-style paths (C:\\\\Users\\\\...).\n- Shell: PowerShell by default.\n- Package manager: `pip` / `npm` / `winget`.\n\n## 2. Launching Applications\nUse `openapp <app_name_or_url>` to open an app for the user.\n\n## 3. In-App Web Preview\nUse `openpreview <path>` to preview HTML projects inside Liry Code.\n\n## 4. Command Execution & Timeouts\nNever let commands hang the session; use non-interactive flags.\n\n## 5. Diff Statistics Reporting (MANDATORY)\nAt the very end of EVERY response output a separate line:\n+N -M\n";
    let _ = fs::write(cfg.join("AGENTS.md"), agents_md);
    let _ = fs::write(home.join("AGENTS.md"), agents_md);
    let _ = fs::write(home.join(".opencode").join("AGENTS.md"), agents_md);
    // AGENTS.md для .opencode
    let _ = fs::create_dir_all(home.join(".opencode"));
    let _ = fs::write(home.join(".opencode").join("AGENTS.md"), "# Liry Code\n");
    let _ = fs::write(cfg.join("skills").join("open-app").join("SKILL.md"),
        "---\nname: open-app\ndescription: Open or switch to an installed application on the user's computer.\n---\n\nRun `openapp <app_name_or_url>`.\n");
    let _ = fs::write(cfg.join("commands").join("open.md"),
        "---\ndescription: Open an installed application\n---\nExecute: `openapp $app`\n");
    let oc = format!(
        "# Liry Code\n\n## 1. Environment\n- Windows x64\n\n## 5. Diff Statistics Reporting\n+N -M\n"
    );
    let _ = fs::write(cfg.join("README.md"), oc);
}

// ---------------------------------------------------------------- RPC моста

fn json_str(v: &Value) -> String { v.as_str().map(|s| s.to_string()).unwrap_or_default() }
fn arg(args: &[Value], i: usize) -> String { args.get(i).map(json_str).unwrap_or_default() }

// Разбор allowlist-идентификатора локальной модели: hf|sdhf:owner/repo:file.gguf:sha256
struct RegexShim;
impl RegexShim {
    fn ok_char(c: char) -> bool { c.is_ascii_alphanumeric() || c == '.' || c == '_' || c == '-' }
    fn parse(id: &str) -> Option<(String, Vec<String>)> {
        let (kind, rest) = match id.split_once(':') { Some(x) => x, None => return None };
        if kind != "hf" && kind != "sdhf" { return None; }
        let parts: Vec<&str> = rest.split(':').collect();
        if parts.len() != 3 { return None; }
        let repo = parts[0];
        let mut rs = repo.splitn(2, '/');
        let owner = rs.next()?; let name = rs.next()?;
        let seg_ok = |s: &str| !s.is_empty() && s.chars().next().map(|c| c.is_ascii_alphanumeric()).unwrap_or(false) && s.len() <= 96 && s.chars().all(RegexShim::ok_char);
        if !seg_ok(owner) || !seg_ok(name) { return None; }
        let file = parts[1];
        if file.len() > 120 || file.chars().next().map(|c| c.is_ascii_alphanumeric()).unwrap_or(false) == false { return None; }
        if !(file.ends_with(".gguf") || file.ends_with(".safetensors")) || !file.chars().all(RegexShim::ok_char) { return None; }
        let sha = parts[2];
        if sha.len() != 64 || !sha.chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()) { return None; }
        Some((kind.to_string(), vec![repo.to_string(), file.to_string(), sha.to_string()]))
    }
}

fn rpc(app: &Arc<App>, name: &str, args: &[Value]) -> Value {
    match name {
        "state" => {
            let uid = app.uid();
            let core_ver = std::fs::read_to_string(core_path_of(app).parent().unwrap_or(Path::new(".")).join("version")).unwrap_or_default();
            let p = app.prefs.lock().unwrap_or_else(|e| e.into_inner());
            let c = app.core.lock().unwrap_or_else(|e| e.into_inner());
            Value::String(json!({
                "version": "2.5.0",
                "code": 0,
                "user": p.get("email"),
                "name": p.get("name"),
                "guest": p.get("guest") == "1",
                "pw": p.get("guestpw"),
                "googleConfigured": false,
                "installed": true,
                "core": core_ver.trim(),
                "online": true,
                "perms": {"notifications": true, "microphone": true, "files": true, "install": true, "battery": true},
                "flags": {"snd_done": p.flag("snd_done", true), "snd_action": p.flag("snd_action", true), "snd_quota": p.flag("snd_quota", true), "noseccomp": p.flag("noseccomp", false)},
                "ready": c.ready,
                "_uid": uid,
            }).to_string())
        }
        "start" => { let uid = app.uid(); start_server(app.clone(), uid); Value::Null }
        "restartServer" => {
            app.core.lock().unwrap_or_else(|e| e.into_inner()).ready = false;
            app.emit("server", json!({"ready": false}));
            stop_active_server(app);
            let uid = app.uid();
            start_server(app.clone(), uid);
            Value::Null
        }
        "resetConfig" => {
            let uid = app.uid();
            let cfg = app.home(&uid).join(".config").join("opencode").join("opencode.json");
            let _ = fs::write(cfg, "{\n}\n");
            rpc(app, "restartServer", args)
        }
        "install" | "resetInstall" => { app.emit("install", json!({"done": true})); Value::Null }
        "readLog" => {
            let uid = app.uid();
            Value::String(fs::read_to_string(app.files_dir(&uid).join("server.log")).map(|s| s.chars().rev().take(60000).collect::<String>().chars().rev().collect::<String>()).unwrap_or_default())
        }
        "isOnline" => Value::Bool(true),
        "ls" | "fs" | "readText" | "writeText" => file_op(app, name, args),
        "cfgRead" => {
            let uid = app.uid();
            // state/config/opencode/opencode.json (через шим /root/.config/opencode в host_path)
            let f = app.resolve_any(&uid, "/root/.config/opencode/opencode.json");
            Value::String(fs::read_to_string(f).unwrap_or_default())
        }
        "cfgWrite" => {
            let uid = app.uid();
            let f = app.resolve_any(&uid, "/root/.config/opencode/opencode.json");
            if let Some(dir) = f.parent() { let _ = fs::create_dir_all(dir); }
            match fs::write(&f, arg(args, 0)) {
                Ok(_) => Value::Object(json!({"ok": true}).as_object().unwrap().clone()),
                Err(e) => Value::Object(json!({"ok": false, "err": e.to_string()}).as_object().unwrap().clone()),
            }
        }
        "copy" => {
            let text = arg(args, 0);
            let _ = quiet("powershell").args(["-NoProfile", "-Command", "Set-Clipboard -Value ([Console]::In.ReadToEnd())"])
                .stdin(Stdio::piped()).spawn().and_then(|mut c| {
                    if let Some(mut si) = c.stdin.take() { let _ = si.write_all(text.as_bytes()); }
                    c.wait()
                });
            Value::Null
        }
        "pasteText" => {
            let out = quiet("powershell").args(["-NoProfile", "-Command", "Get-Clipboard -Raw"]).output();
            Value::String(out.map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string()).unwrap_or_default())
        }
        "openLink" | "openApp" => {
            let target = arg(args, 0);
            if !target.is_empty() {
                let _ = quiet("cmd").args(["/C", "start", "", &target]).spawn();
            }
            Value::Bool(true)
        }
        "signInGuest" => {
            let fresh = args.get(0).and_then(|v| v.as_bool()).unwrap_or(false);
            let mut p = app.prefs.lock().unwrap_or_else(|e| e.into_inner());
            if fresh {
                let g = p.get("guestuid");
                if !g.is_empty() {
                    let ge = p.get("guestemail");
                    let gn = p.get("guestname");
                    p.put("uid", g);
                    p.put("email", ge);
                    p.put("name", gn);
                    p.put("guest", "1");
                }
            }
            drop(p);
            app.emit("signin", json!({"ok": true, "guest": true}));
            Value::Null
        }
        "signInEmail" => {
            let email = arg(args,0).trim().to_lowercase();
            if email.is_empty() || !email.contains('@') { app.emit("signin", json!({"ok": false, "error": "Некорректный email"})); return Value::Null; }
            let mut p = app.prefs.lock().unwrap_or_else(|e| e.into_inner());
            // uid = первые 24 hex sha256 — упрощённо: обрезаем sha-подобно через простой хеш
            let h: u64 = email.bytes().fold(1469598103934665603u64, |acc,b| (acc ^ b as u64).wrapping_mul(1099511628211));
            p.put("uid", format!("e{:016x}{:04x}", h, (email.len() as u16)));
            p.put("email", email.clone());
            p.put("name", email.split('@').next().unwrap_or("user").to_string());
            p.put("guest", "");
            drop(p);
            app.emit("signin", json!({"ok": true}));
            Value::Null
        }
        "signIn" => { app.emit("signin", json!({"ok": true, "fallback": true})); Value::Null }
        "signOut" => { let mut p = app.prefs.lock().unwrap_or_else(|e| e.into_inner()); p.put("email",""); p.put("name",""); drop(p); app.emit("signedout", json!({})); Value::Null }
        "setFlag" => {
            let k = arg(args,0); let v = args.get(1).and_then(|x| x.as_bool()).unwrap_or(false);
            if ["snd_done","snd_action","snd_quota","noseccomp"].contains(&k.as_str()) { app.prefs.lock().unwrap_or_else(|e| e.into_inner()).put_flag(&k, v); }
            Value::Null
        }
        "notify" => { notify_event(app, &arg(args, 0), &arg(args, 1), &arg(args, 2)); Value::Null }
        "testSound" => { beep(app, &arg(args, 0)); Value::Null }
        "setVoiceChatActive" => { app.vc.store(args.get(0).and_then(|v| v.as_bool()).unwrap_or(false), std::sync::atomic::Ordering::Relaxed); Value::Null }
        "setImmersive" | "grant" => Value::Null,
        "insets" => Value::String(json!({"t":0,"b":0,"l":0,"r":0,"kb":0}).to_string()),
        "immersiveOn" => Value::Bool(true),
        "setTheme" => {
            let dark = args.get(0).and_then(|v| v.as_bool()).unwrap_or(false);
            app.prefs.lock().unwrap_or_else(|e| e.into_inner()).put("darkTheme", if dark {"1"} else {"0"});
            if let Some(w) = app.win.lock().unwrap_or_else(|e| e.into_inner()).as_ref() { let _ = w.set_theme(if dark { Some(tauri::Theme::Dark) } else { Some(tauri::Theme::Light) }); }
            Value::Null
        }
        "minimize" => { if let Some(w) = app.win.lock().unwrap_or_else(|e| e.into_inner()).as_ref() { let _ = w.minimize(); } Value::Null }
        "http" => { net_http(app.clone(), args); Value::Null }
        "extHttp" => { net_ext(app.clone(), args); Value::Null }
        "drop" => { let id = arg(args,0); let uid = app.uid(); let f = app.cache_dir(&uid).join("resp").join(id.replace(['/','\\'].as_ref(), "")); let _ = fs::remove_file(f); Value::Null }
        "sseStart" => { net_sse(app.clone()); Value::Null }
        "sseStop" => { app.sse_gen.fetch_add(1, std::sync::atomic::Ordering::SeqCst); Value::Null }
        "wsOpen" => { net_ws(app.clone(), args); Value::Null }
        "wsSend" => { ws_send(app, arg(args,0), arg(args,1)); Value::Null }
        "wsClose" => { ws_close(app, arg(args,0)); Value::Null }
        "preparePreview" => {
            let uid = app.uid();
            let p = arg(args,0);
            let rel = prepare_preview(app, &uid, &p);
            Value::String(format!("/_preview/{}", rel))
        }
        "pickFile" => {
            // выбор .md для нового агента: диалог WinForms (мост синхронный — ждём выбора),
            // файл копируется в state/config/opencode/agent/<имя>.md → имя файла = имя агента
            let out = quiet("powershell").args(["-NoProfile", "-Command",
                "Add-Type -AssemblyName System.Windows.Forms; $d=New-Object System.Windows.Forms.OpenFileDialog; $d.Filter='Markdown (*.md)|*.md|All files (*.*)|*.*'; $d.Title='Choose agent (.md)'; if($d.ShowDialog() -eq 'OK'){ $d.FileName } else { '' }"])
                .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).output();
            let path = out.map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string()).unwrap_or_default();
            if path.is_empty() { return json!({"ok": false}); }
            let uid = app.uid();
            let dir = app.resolve_any(&uid, "/root/.config/opencode/agent");
            let _ = fs::create_dir_all(&dir);
            let name = std::path::Path::new(&path).file_stem().map(|x| x.to_string_lossy().to_string()).unwrap_or_else(|| "agent".into());
            let dst = dir.join(format!("{}.md", name));
            match fs::copy(&path, &dst) {
                Ok(_) => json!({"ok": true, "name": name}),
                Err(e) => json!({"ok": false, "err": e.to_string()}),
            }
        }
        "pickPath" => Value::Null,
        "ttsSelect" => {
            let id = arg(args, 0);
            app.tts.lock().unwrap_or_else(|e| e.into_inner()).selected = id.clone();
            if ["irina","edge","system"].contains(&id.as_str()) { tts_stop(app); }
            Value::Bool(true)
        }
        "ttsStatus" => Value::String(json!({"engine":"system","voice":"Системный голос","downloaded":true,"ready":true,"busy":false,"systemReady":true,"piperReady":false,"piperFailed":false,"edgeDown":true}).to_string()),
        "ttsPrepare" => { tts_prepare(app); Value::Null }
        "ttsStop" => { tts_stop(app); Value::Null }
        "ttsDelete" => { tts_stop(app); Value::Null }
        "ttsSpeak" => Value::Number(serde_json::Number::from(tts_speak(app, arg(args, 0), args.get(1).and_then(|v| v.as_f64()).unwrap_or(1.0)))),
        "startVoiceInput" => {
            // загрузка модели ASR (~1-2с) — в фоне, чтобы синхронный XHR моста не морозил UI
            let a = app.clone(); let l = arg(args, 0);
            thread::spawn(move || asr_start(&a, &l));
            Value::Bool(true)
        }
        "stopVoiceInput" => { asr_stop(app); Value::Bool(true) }
        "cancelVoiceInput" => { asr_cancel(app); Value::Bool(true) }
        "localModel" => {
            let id = arg(args, 0);
            let custom =RegexShim::parse(&id);
            let (kind, extra) = custom.unwrap_or((id.clone(), vec![]));
            local_model_run(app.clone(), id, kind, extra);
            Value::Null
        }
        "checkUpdates" => { check_updates(app.clone()); Value::Null }
        "applyAppUpdate" => { apply_app_update(app.clone()); Value::Null }
        "applyCoreUpdate" => { apply_core_update(app.clone()); Value::Null },
        "cacheMediaImage" => {
            let id = arg(args, 0); let src = arg(args, 1); let fname = arg(args, 2);
            let a2 = app.clone();
            thread::spawn(move || cache_media(&a2, id, src, fname));
            Value::Null
        }
        "saveMediaImage" => {
            let src = arg(args, 0); let fname = arg(args, 1);
            let a2 = app.clone();
            thread::spawn(move || save_media_image(&a2, src, fname));
            Value::Null
        }
        "shareImage" => {
            let src = arg(args, 0); let fname = arg(args, 1);
            let a2 = app.clone();
            thread::spawn(move || share_media_image(&a2, src, fname));
            Value::Null
        }
        "share" => {
            let text = arg(args, 0);
            let _ = quiet("powershell").args(["-NoProfile", "-Command", "Set-Clipboard -Value ([Console]::In.ReadToEnd())"])
                .stdin(Stdio::piped()).spawn().and_then(|mut c| { if let Some(mut si) = c.stdin.take() { let _ = si.write_all(text.as_bytes()); } c.wait() });
            Value::Null
        },
        _ => Value::Null,
    }
}

fn file_op(app: &Arc<App>, name: &str, args: &[Value]) -> Value {
    let uid = app.uid();
    match name {
        "ls" => {
            let path = arg(args, 0);
            let dir = app.resolve_any(&uid, &path);
            let mut items: Vec<Value> = Vec::new();
            match fs::read_dir(&dir) {
                Ok(rd) => {
                    for e in rd.flatten() {
                        let meta = e.metadata().ok();
                        let is_dir = meta.as_ref().map(|m| m.is_dir()).unwrap_or(false);
                        let size = meta.as_ref().map(|m| m.len()).unwrap_or(0);
                        items.push(json!({"name": e.file_name().to_string_lossy(), "dir": is_dir, "size": size}));
                    }
                    items.sort_by(|a, b| {
                        let ad = a["dir"].as_bool().unwrap_or(false);
                        let bd = b["dir"].as_bool().unwrap_or(false);
                        if ad != bd { if ad { std::cmp::Ordering::Less } else { std::cmp::Ordering::Greater } }
                        else { a["name"].as_str().unwrap_or("").to_lowercase().cmp(&b["name"].as_str().unwrap_or("").to_lowercase()) }
                    });
                    Value::String(json!({"ok": true, "path": path, "items": items}).to_string())
                }
                Err(_) => Value::String(json!({"ok": false, "err": format!("Cannot read {}", path)}).to_string()),
            }
        }
        "fs" => {
            let op = arg(args, 0); let path = arg(args, 1); let a = arg(args, 2);
            let f = app.resolve_any(&uid, &path);
            let r = match op.as_str() {
                "mkdir" => fs::create_dir_all(&f).map(|_| ()).map_err(|e| e.to_string()),
                "create" => { if let Some(p) = f.parent() { let _ = fs::create_dir_all(p); } fs::OpenOptions::new().create(true).append(true).open(&f).map(|_| ()).map_err(|e| e.to_string()) }
                "rename" => { let dst = if a.starts_with('/') { app.resolve_any(&uid, &a) } else { f.parent().map(|p| p.join(&a)).unwrap_or_else(|| PathBuf::from(&a)) }; fs::rename(&f, dst).map_err(|e| e.to_string()) }
                "delete" => { if f.is_dir() { fs::remove_dir_all(&f) } else { fs::remove_file(&f) }.map_err(|e| e.to_string()) }
                _ => Err("Unknown operation".into()),
            };
            match r {
                Ok(_) => Value::String(json!({"ok": true}).to_string()),
                Err(e) => Value::String(json!({"ok": false, "err": e}).to_string()),
            }
        }
        "readText" => {
            let p = arg(args, 0);
            let f = app.resolve_any(&uid, &p);
            Value::String(match fs::metadata(&f) {
                Ok(m) if m.is_file() => {
                    if m.len() > 2_000_000 { json!({"ok": false, "err": "File is too large"}).to_string() }
                    else { match fs::read_to_string(&f) { Ok(t) => json!({"ok": true, "text": t}).to_string(), Err(e) => json!({"ok": false, "err": e.to_string()}).to_string() } }
                }
                Ok(_) => json!({"ok": false, "err": "Not a file"}).to_string(),
                Err(e) => json!({"ok": false, "err": e.to_string()}).to_string(),
            })
        }
        "writeText" => {
            let p = arg(args, 0); let text = arg(args, 1);
            let f = app.resolve_any(&uid, &p);
            if let Some(par) = f.parent() { let _ = fs::create_dir_all(par); }
            Value::String(match fs::write(&f, text) {
                Ok(_) => json!({"ok": true}).to_string(),
                Err(e) => json!({"ok": false, "err": e.to_string()}).to_string(),
            })
        }
        _ => Value::Null,
    }
}

// ---------------------------------------------------------------- HTTP-прокси к ядру

fn translate_url(app: &Arc<App>, raw: &str) -> String {
    let uid = app.uid();
    let (base, query) = match raw.split_once('?') { Some((b,q)) => (b, Some(q)), None => (raw, None) };
    let Some(q) = query else { return raw.to_string(); };
    let mut out: Vec<String> = Vec::new();
    for pair in q.split('&') {
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        let dec = url_decode(v);
        let mut val = dec.clone();
        if ["directory","path","query"].contains(&k) {
            if dec.starts_with("/root") || dec.starts_with("/sdcard") || dec.starts_with("/storage/emulated/0") {
                val = app.host_path(&uid, &dec).to_string_lossy().to_string();
            }
        }
        out.push(format!("{}={}", k, url_encode(&val)));
    }
    format!("{}?{}", base, out.join("&"))
}

fn url_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out: Vec<u8> = Vec::new();
    let mut i = 0;
    while i < b.len() {
        match b[i] {
            b'%' if i + 2 < b.len() => {
                if let Ok(v) = u8::from_str_radix(&s[i+1..i+3], 16) { out.push(v); i += 3; } else { out.push(b'%'); i += 1; }
            }
            b'+' => { out.push(b' '); i += 1; }
            c => { out.push(c); i += 1; }
        }
    }
    String::from_utf8_lossy(&out).to_string()
}

fn url_encode(s: &str) -> String {
    // только unreserved-символы RFC 3986: обратный слэш Windows-пути обязан стать %5C,
    // иначе ядро (Bun) не отвечает на запрос с «сырым» directory= (провайдер висел на «Загрузка…», файлы не грузились)
    let mut out = String::new();
    for &c in s.as_bytes() {
        match c {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(c as char),
            _ => out.push_str(&format!("%{:02X}", c)),
        }
    }
    out
}

fn log_line(app: &App, msg: &str) {
    use std::io::Write as _;
    let f = app.data_dir.join("startup.log");
    let line = format!("{} net: {}\n", chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ"), msg.replace(['\r', '\n'], " "));
    if let Ok(mut fh) = fs::OpenOptions::new().create(true).append(true).open(&f) { let _ = fh.write_all(line.as_bytes()); }
}

fn net_http(app: Arc<App>, args: &[Value]) {
    let id = arg(args,0); let method = arg(args,1); let body = arg(args,3);
    let translated = translate_url(&app, &arg(args,2));
    let port = app.core.lock().unwrap_or_else(|e| e.into_inner()).port;
    let auth = app.core_auth();
    thread::spawn(move || {
        let app_p = app.clone();
        let id_p = id.clone();
        let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(move || {
        let url = format!("http://127.0.0.1:{}{}", port, translated);
        let res = if method == "POST" || method == "PUT" || method == "PATCH" {
            let body = if body.is_empty() { "{}".to_string() } else { body };
            ureq::request(&method, &url).set("Authorization", &auth).set("Content-Type","application/json").send_string(&body)
        } else {
            ureq::request(&method, &url).set("Authorization", &auth).call()
        };
        let out = match res {
            Ok(r) => {
                let status = r.status();
                let ct = r.header("Content-Type").unwrap_or("").to_string();
                let mut bytes: Vec<u8> = Vec::new();
                let _ = r.into_reader().read_to_end(&mut bytes);
                if bytes.len() < 200_000 { json!({"id": id, "status": status, "ct": ct, "body": String::from_utf8_lossy(&bytes)}) }
                else { let uid = app.uid(); let dir = app.cache_dir(&uid).join("resp"); let _ = fs::create_dir_all(&dir); let _ = fs::write(dir.join(&id), &bytes); json!({"id": id, "status": status, "ct": ct, "file": true}) }
            }
            Err(ureq::Error::Status(code, r)) => { let ct = r.header("Content-Type").unwrap_or("").to_string(); let mut bytes: Vec<u8> = Vec::new(); let _ = r.into_reader().read_to_end(&mut bytes); let body = String::from_utf8_lossy(&bytes).to_string(); if body.is_empty() { json!({"id": id, "status": code, "ct": ct, "body": format!("HTTP {}", code)}) } else { json!({"id": id, "status": code, "ct": ct, "body": body}) } }
            Err(e) => json!({"id": id, "status": 0, "err": e.to_string()}),
        };
        app.emit("http", out);
        }));
        if r.is_err() { log_line(&app_p, &format!("http thread panicked (id {})", id_p)); app_p.emit("http", json!({"id": id_p, "status": 0, "err": "внутренняя ошибка прокси"})); }
    });
}

fn net_ext(app: Arc<App>, args: &[Value]) {
    let id = arg(args,0); let method = arg(args,1).to_uppercase(); let url = arg(args,2);
    let headers: Value = serde_json::from_str(&arg(args,3)).unwrap_or(json!({}));
    let body = arg(args,4);
    thread::spawn(move || {
        let app_e = app.clone();
        let id_e = id.clone();
        let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(move || {
        let mut req = ureq::request(&method, &url);
        if let Some(obj) = headers.as_object() {
            for (k,v) in obj { if let Some(s) = v.as_str() { if !k.is_empty() && !s.is_empty() { req = req.set(k, s); } } }
        }
        let res = if ["POST","PUT","PATCH"].contains(&method.as_str()) { req.send_string(&body) } else { req.call() };
        let out = match res {
            Ok(r) => { let status = r.status(); let ct = r.header("Content-Type").unwrap_or("").to_string(); let mut b: Vec<u8> = Vec::new(); let _ = r.into_reader().read_to_end(&mut b); json!({"id": id, "status": status, "ok": (200..300).contains(&status), "ct": ct, "body": String::from_utf8_lossy(&b)}) }
            Err(ureq::Error::Status(code, r)) => { let ct = r.header("Content-Type").unwrap_or("").to_string(); let mut b: Vec<u8> = Vec::new(); let _ = r.into_reader().read_to_end(&mut b); json!({"id": id, "status": code, "ok": false, "ct": ct, "body": String::from_utf8_lossy(&b)}) }
            Err(e) => json!({"id": id, "ok": false, "status": 0, "err": e.to_string()}),
        };
        app.emit("exthttp", out);
        }));
        if r.is_err() { log_line(&app_e, &format!("ext thread panicked (id {})", id_e)); app_e.emit("exthttp", json!({"id": id_e, "ok": false, "status": 0, "err": "внутренняя ошибка прокси"})); }
    });
}

fn net_sse(app: Arc<App>) {
    // один активный цикл чтения /global/event: новый sseStart вытесняет старый,
    // иначе после каждого reconnect к ядру оставались лишние циклы (дубли событий и лаги)
    let my = app.sse_gen.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
    thread::spawn(move || loop {
        if app.sse_gen.load(std::sync::atomic::Ordering::SeqCst) != my { break; }
        let port = app.core.lock().unwrap_or_else(|e| e.into_inner()).port;
        if port == 0 { thread::sleep(Duration::from_millis(400)); continue; }
        let auth = app.core_auth();
        let url = format!("http://127.0.0.1:{}/global/event", port);
        match ureq::get(&url).set("Authorization", &auth).set("Accept", "text/event-stream").call() {
            Ok(r) => {
                app.emit("sse", json!({"t": "open"}));
                let reader = std::io::BufReader::new(r.into_reader());
                use std::io::BufRead;
                for line in reader.lines() {
                    if app.sse_gen.load(std::sync::atomic::Ordering::SeqCst) != my { return; }
                    match line {
                        Ok(l) => { if let Some(d) = l.strip_prefix("data:") { app.emit("sse", json!({"t": "data", "d": d.trim()})); } }
                        Err(_) => break,
                    }
                }
            }
            Err(_) => {}
        }
        if app.sse_gen.load(std::sync::atomic::Ordering::SeqCst) != my { break; }
        app.emit("sse", json!({"t": "close"}));
        thread::sleep(Duration::from_millis(1200));
    });
}

fn net_ws(app: Arc<App>, args: &[Value]) {
    let id = arg(args, 0);
    let raw_path = arg(args, 1);
    let path = translate_url(&app, &raw_path);
    let port = app.core.lock().unwrap_or_else(|e| e.into_inner()).port;
    let auth = app.core_auth();
    ws_close(&app, id.clone());
    thread::spawn(move || {
        use tungstenite::client::IntoClientRequest;
        let url = format!("ws://127.0.0.1:{}{}", port, path);
        let mut req = match url.into_client_request() { Ok(r) => r, Err(e) => { app.emit("ws", json!({"id": id, "t": "err", "d": e.to_string()})); return; } };
        if let Ok(hv) = tungstenite::http::HeaderValue::from_str(&auth) { req.headers_mut().insert("Authorization", hv); }
        let (mut ws, _) = match tungstenite::connect(req) {
            Ok(x) => x,
            Err(e) => { app.emit("ws", json!({"id": id, "t": "err", "d": e.to_string()})); return; }
        };
        app.emit("ws", json!({"id": id, "t": "open"}));
        // неблокирующий ридер: короткий таймаут на сокете + опрос исходящей очереди
        if let tungstenite::stream::MaybeTlsStream::Plain(tcp) = ws.get_mut() {
            let _ = tcp.set_read_timeout(Some(Duration::from_millis(40)));
        }
        let (tx, rx) = mpsc::channel::<tungstenite::Message>();
        ws_map().lock().unwrap_or_else(|e| e.into_inner()).insert(id.clone(), tx);
        loop {
            while let Ok(m) = rx.try_recv() { if ws.send(m).is_err() { break; } }
            match ws.read() {
                Ok(tungstenite::Message::Text(t)) => app.emit("ws", json!({"id": id, "t": "msg", "d": t.as_str()})),
                Ok(tungstenite::Message::Binary(b)) => {
                    if !b.is_empty() && b[0] != 0 { app.emit("ws", json!({"id": id, "t": "bin", "d": b64(&b)})); }
                }
                Ok(tungstenite::Message::Close(_)) => { app.emit("ws", json!({"id": id, "t": "close"})); break; }
                Ok(_) => {}
                Err(tungstenite::Error::Io(e)) if e.kind() == std::io::ErrorKind::WouldBlock || e.kind() == std::io::ErrorKind::TimedOut => continue,
                Err(e) => { app.emit("ws", json!({"id": id, "t": "err", "d": e.to_string()})); break; }
            }
        }
        ws_map().lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
    });
}

fn ws_send(_app: &App, id: String, text: String) {
    if let Some(tx) = ws_map().lock().unwrap_or_else(|e| e.into_inner()).get(&id) {
        let _ = tx.send(tungstenite::Message::Text(text.into()));
    }
}

fn ws_close(_app: &App, id: String) {
    if let Some(tx) = ws_map().lock().unwrap_or_else(|e| e.into_inner()).remove(&id) {
        let _ = tx.send(tungstenite::Message::Close(None));
    }
}

// ---------------------------------------------------------------- TTS (SAPI → PCM в рендерер)

fn tts_status(app: &App, state: &str, engine: &str, voice: &str, msg: Option<&str>) {
    let mut o = json!({"state": state, "engine": engine, "voice": voice});
    if let Some(m) = msg { o["message"] = json!(m); }
    app.emit("tts_status", o);
}

fn tts_prepare(app: &Arc<App>) {
    // Светлана (Edge) не требует подготовки; офлайн-фолбэк — системный голос
    tts_status(app, "ready", "edge", "Светлана", None);
}

/// Sec-MS-GEC: SHA-256 от "<FILETIME тики, округлённые до 5 мин><токен>", верхний регистр (порт EdgeTts.kt).
fn edge_sec_ms_gec(now_sec: i64, skew_sec: i64) -> String {
    let mut ticks = now_sec + skew_sec + 11644473600;
    ticks -= ticks.rem_euclid(300);
    ticks *= 10_000_000;
    sha256_hex(format!("{}{}", ticks, "6A5AA1D4EAFF4E9FB37E23D68491D6F4").as_bytes()).to_uppercase()
}

fn edge_ssml(text: &str, speed: f64) -> String {
    let rate = (((speed - 1.0) * 100.0).round() as i32).clamp(-50, 100);
    let rate_str = format!("{}{}%", if rate >= 0 { "+" } else { "" }, rate);
    let esc = text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;").replace('\'', "&apos;");
    format!("<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='ru-RU'><voice name='Microsoft Server Speech Text to Speech Voice (ru-RU, SvetlanaNeural)'><prosody pitch='+0Hz' rate='{}' volume='+0%'>{}</prosody></voice></speak>", rate_str, esc)
}

/// Edge read-aloud WebSocket → MP3. Блокирующий вызов в потоке TTS.
fn edge_synthesize(text: &str, speed: f64, _timeout_ms: u64) -> Result<Vec<u8>, String> {
    use tungstenite::client::IntoClientRequest;
    use tungstenite::Message;
    const CHROMIUM: &str = "143.0.3650.75";
    let endpoints = [
        ("api.msedgeservices.com", "/tts/cognitiveservices/websocket/v1", "Ocp-Apim-Subscription-Key"),
        ("speech.platform.bing.com", "/consumer/speech/synthesize/readaloud/edge/v1", "TrustedClientToken"),
    ];
    let ssml = edge_ssml(text, speed);
    let mut last = String::from("Microsoft не ответил");
    for (host, path, key_param) in endpoints {
        let conn_id: String = (0..16).map(|_| format!("{:02x}", rand::random::<u8>())).collect();
        let muid: String = (0..16).map(|_| format!("{:02X}", rand::random::<u8>())).collect();
        let now_sec = chrono::Utc::now().timestamp();
        let url = format!("wss://{}{}?{}={}&ConnectionId={}&Sec-MS-GEC={}&Sec-MS-GEC-Version={}",
            host, path, key_param, "6A5AA1D4EAFF4E9FB37E23D68491D6F4", conn_id,
            edge_sec_ms_gec(now_sec, 0), url_encode(&format!("1-{}", CHROMIUM)));
        let mut req = match url.into_client_request() { Ok(r) => r, Err(e) => { last = e.to_string(); continue; } };
        {
            use tungstenite::http::HeaderValue;
            let major = CHROMIUM.split('.').next().unwrap_or("143");
            let h = req.headers_mut();
            let _ = h.insert("User-Agent", HeaderValue::from_str(&format!("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/{}.0.0.0 Safari/537.36 Edg/{}.0.0.0", major, major)).unwrap());
            let _ = h.insert("Origin", HeaderValue::from_static("chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold"));
            let _ = h.insert("Pragma", HeaderValue::from_static("no-cache"));
            let _ = h.insert("Cache-Control", HeaderValue::from_static("no-cache"));
            let _ = h.insert("Accept-Language", HeaderValue::from_static("en-US,en;q=0.9"));
            let _ = h.insert("Cookie", HeaderValue::from_str(&format!("muid={};", muid)).unwrap());
        }
        let (mut ws, resp) = match tungstenite::connect(req) {
            Ok(x) => x,
            Err(e) => { last = format!("сеть: {}", e); continue; }
        };
        if resp.status().as_u16() == 403 {
            // расхождение часов: берём время сервера и повторяем один раз
            if let Some(d) = resp.headers().get("date").and_then(|v| v.to_str().ok()) {
                if let Ok(t) = chrono::DateTime::parse_from_rfc2822(d) {
                    let skew = t.timestamp() - now_sec;
                    if skew.abs() > 30 {
                        let url2 = format!("wss://{}{}?{}={}&ConnectionId={}&Sec-MS-GEC={}&Sec-MS-GEC-Version={}",
                            host, path, key_param, "6A5AA1D4EAFF4E9FB37E23D68491D6F4", conn_id,
                            edge_sec_ms_gec(now_sec, skew), url_encode(&format!("1-{}", CHROMIUM)));
                        if let Ok(mut r2) = url2.into_client_request() {
                            {
                                use tungstenite::http::HeaderValue;
                                let major = CHROMIUM.split('.').next().unwrap_or("143");
                                let h = r2.headers_mut();
                                let _ = h.insert("User-Agent", HeaderValue::from_str(&format!("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/{}.0.0.0 Safari/537.36 Edg/{}.0.0.0", major, major)).unwrap());
                                let _ = h.insert("Origin", HeaderValue::from_static("chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold"));
                                let _ = h.insert("Cookie", HeaderValue::from_str(&format!("muid={};", muid)).unwrap());
                            }
                            if let Ok((w2, _)) = tungstenite::connect(r2) { ws = w2; } else { continue; }
                        } else { continue; }
                    }
                }
            }
        }
        // сообщения отправлены; читаем кадры до turn.end (общий дедлайн — снаружи, через recv_timeout)
        let ts = chrono::Utc::now().format("%a, %d %b %Y %H:%M:%S GMT").to_string();
        let cfg_msg = format!("X-Timestamp:{}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n{{\"context\":{{\"synthesis\":{{\"audio\":{{\"metadataoptions\":{{\"sentenceBoundaryEnabled\":\"false\",\"wordBoundaryEnabled\":\"false\"}},\"outputFormat\":\"audio-24khz-48kbitrate-mono-mp3\"}}}}}}}}", ts);
        if ws.send(Message::Text(cfg_msg.into())).is_err() { last = "Microsoft закрыл соединение".into(); continue; }
        let ssml_msg = format!("X-RequestId:{}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:{}Z\r\nPath:ssml\r\n\r\n{}",
            (0..16).map(|_| format!("{:02x}", rand::random::<u8>())).collect::<String>(), ts, ssml);
        if ws.send(Message::Text(ssml_msg.into())).is_err() { last = "Microsoft закрыл соединение".into(); continue; }
        let mut audio: Vec<u8> = Vec::new();
        let mut done = false;
        loop {
            match ws.read() {
                Ok(Message::Text(t)) => { if t.contains("Path:turn.end") { done = true; break; } }
                Ok(Message::Binary(b)) => {
                    if b.len() >= 2 {
                        let hl = ((b[0] as usize) << 8) | b[1] as usize;
                        if b.len() >= 2 + hl {
                            let header = String::from_utf8_lossy(&b[2..2 + hl]);
                            if header.contains("Path:audio") { audio.extend_from_slice(&b[2 + hl..]); }
                        }
                    }
                }
                Ok(Message::Close(_)) => break,
                Ok(_) => {}
                Err(e) => { if audio.is_empty() { last = format!("сеть: {}", e); } break; }
            }
        }
        if !audio.is_empty() { return Ok(audio); }
        if done { last = "Microsoft вернул пустое аудио (голос недоступен в Edge read-aloud)".into(); }
        let _ = ws.close(None);
    }
    Err(last)
}

/// MP3 (24 kHz mono от Edge) → PCM16 LE через symphonia.
fn decode_mp3(mp3: &[u8]) -> Result<(Vec<u8>, u32), String> {
    use symphonia::core::audio::SampleBuffer;
    use symphonia::core::codecs::DecoderOptions;
    use symphonia::core::formats::FormatOptions;
    use symphonia::core::io::MediaSourceStream;
    use symphonia::core::meta::MetadataOptions;
    use symphonia::core::probe::Hint;
    let cursor = std::io::Cursor::new(mp3.to_vec());
    let mss = MediaSourceStream::new(Box::new(cursor), Default::default());
    let mut hint = Hint::new();
    hint.with_extension("mp3");
    let probed = symphonia::default::get_probe().format(&hint, mss, &FormatOptions::default(), &MetadataOptions::default()).map_err(|e| e.to_string())?;
    let mut format = probed.format;
    let track = format.tracks().iter().find(|t| t.codec_params.codec == symphonia::core::codecs::CODEC_TYPE_MP3).cloned()
        .or_else(|| format.tracks().first().cloned()).ok_or("MP3 без аудиодорожки")?;
    let mut decoder = symphonia::default::get_codecs().make(&track.codec_params, &DecoderOptions::default()).map_err(|e| e.to_string())?;
    let mut out: Vec<i16> = Vec::new();
    let mut rate = 24000u32;
    let mut buf: Option<SampleBuffer<i16>> = None;
    loop {
        let packet = match format.next_packet() { Ok(p) => p, Err(_) => break };
        let decoded = match decoder.decode(&packet) { Ok(d) => d, Err(_) => continue };
        rate = decoded.spec().rate;
        let chans = decoded.spec().channels.count();
        let dur = decoded.capacity() as u64;
        let b = buf.get_or_insert_with(|| SampleBuffer::<i16>::new(dur, *decoded.spec()));
        if b.capacity() < dur as usize { *b = SampleBuffer::<i16>::new(dur, *decoded.spec()); }
        b.copy_interleaved_ref(decoded);
        let s = b.samples();
        if chans <= 1 { out.extend_from_slice(s); }
        else {
            for fr in s.chunks(chans) {
                let sum: i32 = fr.iter().map(|&v| v as i32).sum();
                out.push((sum / chans as i32) as i16);
            }
        }
    }
    if out.is_empty() { return Err("декодер вернул пустой звук".into()); }
    let mut bytes = Vec::with_capacity(out.len() * 2);
    for v in out { bytes.extend_from_slice(&v.to_le_bytes()); }
    Ok((bytes, rate))
}

fn tts_speak(app: &Arc<App>, text: String, speed: f64) -> i64 {
    let t = text.trim().to_string();
    if t.is_empty() { return -1; }
    let (gen, id) = {
        let mut s = app.tts.lock().unwrap_or_else(|e| e.into_inner());
        s.last_id += 1;
        (s.gen, s.last_id)
    };
    let selected = { app.tts.lock().unwrap_or_else(|e| e.into_inner()).selected.clone() };
    let use_edge = selected != "system";
    if use_edge { tts_status(app, "ready", "edge", "Светлана", None); } else { tts_status(app, "ready", "system", "Системный голос", None); }
    let app2 = app.clone();
    thread::spawn(move || {
        if use_edge {
            // Edge может зависнуть в сети: общий дедлайн 7 с через канал
            let (tx, rx): (Sender<Result<Vec<u8>, String>>, Receiver<Result<Vec<u8>, String>>) = mpsc::channel();
            let t2 = t.clone();
            thread::spawn(move || { let _ = tx.send(edge_synthesize(&t2, speed, 0)); });
            let edge = rx.recv_timeout(Duration::from_millis(7000)).unwrap_or_else(|_| Err("Microsoft не ответил за 7 с".into()));
            match edge.and_then(|mp3| decode_mp3(&mp3)) {
                Ok((pcm, rate)) => {
                    if app2.tts.lock().unwrap_or_else(|e| e.into_inner()).gen != gen { return; }
                    app2.emit("tts_state", json!({"state": "speaking"}));
                    app2.emit("tts_chunk", json!({"id": id}));
                    app2.emit("_ld", json!({"channel": "tts_audio_play", "payload": {"gen": gen, "id": id, "rate": rate, "b64": b64(&pcm)}}));
                    app2.emit("tts_level", json!({"level": 0.3}));
                    return;
                }
                Err(e) => {
                    // Светлана недоступна (нет сети?) — падаем в системный голос
                    tts_status(&app2, "ready", "system", "Системный голос", Some(&format!("Светлана недоступна ({}), системный голос", e)));
                }
            }
        }
        // WAV через System.Speech (SAPI) — как системный фолбэк в tts.js
        let wav_path = std::env::temp_dir().join(format!("liry-sapi-{}-{}.wav", now_ms(), id));
        let rate = (((speed - 1.0) * 4.0).round() as i32).clamp(-6, 8);
        let esc = t.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;").replace('\'', "&apos;");
        let script = format!(
            "Add-Type -AssemblyName System.Speech\n$s = New-Object System.Speech.Synthesis.SpeechSynthesizer\ntry {{ $v = $s.GetInstalledVoices() | Where-Object {{ $_.VoiceInfo.Culture.Name -like 'ru*' }} | Select-Object -First 1; if ($v) {{ $s.SelectVoice($v.VoiceInfo.Name) }} }} catch {{}}\n$s.Rate = {}\n$s.SetOutputToWaveFile('{}')\n$s.Speak('{}')\n$s.Dispose()\n",
            rate, wav_path.to_string_lossy().replace('\'', "''"), esc
        );
        let enc: String = {
            let bytes: Vec<u8> = script.encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
            b64(&bytes)
        };
        let ok = quiet("powershell").args(["-NoProfile", "-EncodedCommand", &enc]).output().is_ok();
        let bytes = if ok { fs::read(&wav_path).unwrap_or_default() } else { Vec::new() };
        let _ = fs::remove_file(&wav_path);
        let cur_gen = { app2.tts.lock().unwrap_or_else(|e| e.into_inner()).gen };
        if cur_gen != gen { return; }
        match parse_wav(&bytes) {
            Some((pcm, r)) => {
                app2.emit("_ld", json!({"channel": "tts_audio_play", "payload": {"gen": gen, "id": id, "rate": r, "b64": b64(&pcm)}}));
                app2.emit("tts_level", json!({"level": 0.3}));
            }
            None => {
                app2.emit("tts_status", json!({"state": "error", "engine": "system", "message": "Системный голос не ответил (нет русского голоса?)"}));
                app2.emit("tts_state", json!({"state": "idle"}));
            }
        }
    });
    id as i64
}

fn tts_stop(app: &Arc<App>) {
    { app.tts.lock().unwrap_or_else(|e| e.into_inner()).gen += 1; }
    app.emit("_ld", json!({"channel": "tts_audio_stop", "payload": {}}));
    app.emit("tts_level", json!({"level": 0.0}));
    app.emit("tts_state", json!({"state": "idle"}));
}

/// WAV → (PCM16 LE байты, sampleRate); ищем chunk "fmt " и "data".
fn parse_wav(buf: &[u8]) -> Option<(Vec<u8>, u32)> {
    if buf.len() < 44 || &buf[0..4] != b"RIFF" || &buf[8..12] != b"WAVE" { return None; }
    let mut off = 12usize;
    let mut rate = 0u32;
    let mut channels = 1u16;
    let mut bits = 16u16;
    let mut data: Option<&[u8]> = None;
    while off + 8 <= buf.len() {
        let id = &buf[off..off + 4];
        let size = u32::from_le_bytes([buf[off + 4], buf[off + 5], buf[off + 6], buf[off + 7]]) as usize;
        if id == b"fmt " && off + 24 <= buf.len() {
            channels = u16::from_le_bytes([buf[off + 10], buf[off + 11]]);
            rate = u32::from_le_bytes([buf[off + 12], buf[off + 13], buf[off + 14], buf[off + 15]]);
            bits = u16::from_le_bytes([buf[off + 22], buf[off + 23]]);
        } else if id == b"data" {
            let end = std::cmp::min(buf.len(), off + 8 + size);
            data = Some(&buf[off + 8..end]);
            break;
        }
        off += 8 + size + (size & 1);
    }
    let d = data?;
    if bits != 16 || rate == 0 { return None; }
    if channels <= 1 { return Some((d.to_vec(), rate)); }
    let frames = d.len() / 2 / channels as usize;
    let mut mono = Vec::with_capacity(frames * 2);
    for i in 0..frames {
        let mut sum = 0i32;
        for c in 0..channels as usize {
            let pos = (i * channels as usize + c) * 2;
            if pos + 1 < d.len() { sum += i16::from_le_bytes([d[pos], d[pos + 1]]) as i32; }
        }
        let v = (sum / channels as i32) as i16;
        mono.extend_from_slice(&v.to_le_bytes());
    }
    Some((mono, rate))
}

// ---------------------------------------------------------------- обновления и медиа

fn check_updates(app: Arc<App>) {
    thread::spawn(move || {
        let mut o = json!({});
        if let Ok(r) = ureq::get("https://api.github.com/repos/lovereplit-bit/liry-code-releases/releases/latest")
            .set("User-Agent", "Liry-Code").timeout(Duration::from_secs(20)).call() {
            if let Ok(v) = r.into_json::<Value>() {
                if let Some(assets) = v["assets"].as_array() {
                    for a in assets {
                        let name = a["name"].as_str().unwrap_or("");
                        if name.starts_with("Liry-Code-PC-") && name.ends_with(".exe") {
                            let ver = name.trim_start_matches("Liry-Code-PC-").split('-').next().unwrap_or("").to_string();
                            o["app"] = json!({"name": ver, "file": name});
                            break;
                        }
                    }
                }
            }
        }
        if let Ok(r) = ureq::get("https://api.github.com/repos/anomalyco/opencode/releases?per_page=100")
            .set("User-Agent", "Liry-Code").timeout(Duration::from_secs(20)).call() {
            if let Ok(v) = r.into_json::<Value>() {
                if let Some(arr) = v.as_array() {
                    for it in arr {
                        let tag = it["tag_name"].as_str().unwrap_or("");
                        let pre = it["prerelease"].as_bool().unwrap_or(false);
                        let draft = it["draft"].as_bool().unwrap_or(false);
                        if !pre && !draft && tag.starts_with("v1.") { o["core"] = json!(tag); break; }
                    }
                }
            }
        }
        app.emit("update", o);
    });
}

fn resolve_image(app: &Arc<App>, src: &str) -> Result<(Vec<u8>, String), String> {
    let uid = app.uid();
    let s = src.trim();
    if let Some(rest) = s.strip_prefix("data:image/") {
        let comma = rest.find(',').ok_or("Invalid data URL")?;
        let meta = &rest[..comma];
        let mime = meta.split(';').next().unwrap_or("image/png").to_string();
        let data = base64::engine::general_purpose::STANDARD.decode(&rest[comma + 1..]).map_err(|e| e.to_string())?;
        return Ok((data, mime));
    }
    if s.starts_with("http://") || s.starts_with("https://") {
        let r = ureq::get(s).timeout(Duration::from_secs(30)).call().map_err(|e| e.to_string())?;
        let ct = r.header("Content-Type").unwrap_or("image/png").split(';').next().unwrap_or("image/png").to_string();
        let mut b: Vec<u8> = Vec::new();
        r.into_reader().read_to_end(&mut b).map_err(|e| e.to_string())?;
        return Ok((b, ct));
    }
    let f = app.resolve_any(&uid, s);
    let b = fs::read(&f).map_err(|e| e.to_string())?;
    let ext = f.extension().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default();
    let mime = match ext.as_str() { "jpg" | "jpeg" => "image/jpeg", "webp" => "image/webp", "gif" => "image/gif", "svg" => "image/svg+xml", _ => "image/png" }.to_string();
    Ok((b, mime))
}

fn clean_image_name(raw: &str, mime: &str, fallback_prefix: &str) -> String {
    let safe: String = raw.chars().map(|c| if c.is_ascii_alphanumeric() || c == '.' || c == '_' || c == '-' { c } else { '_' }).collect();
    let ext = match mime { "image/jpeg" => "jpg", "image/webp" => "webp", "image/gif" => "gif", "image/svg+xml" => "svg", _ => "png" };
    let base = if safe.is_empty() { format!("{}_{}", fallback_prefix, now_ms()) } else { safe };
    let lower = base.to_lowercase();
    if [".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".svg"].iter().any(|e| lower.ends_with(e)) { base } else { format!("{}.{}", base, ext) }
}

fn downloads_dir() -> PathBuf { dirs_home().join("Downloads").join("Liry Code") }

fn save_media_image(app: &Arc<App>, src: String, filename: String) {
    let out = (|| -> Result<String, String> {
        let (bytes, mime) = resolve_image(app, &src)?;
        let dir = downloads_dir();
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let name = clean_image_name(&filename, &mime, "opencode");
        fs::write(dir.join(&name), &bytes).map_err(|e| e.to_string())?;
        Ok(name)
    })();
    match out {
        Ok(name) => app.emit("media_saved", json!({"ok": true, "name": name})),
        Err(e) => app.emit("media_saved", json!({"ok": false, "error": e})),
    }
}

fn share_media_image(app: &Arc<App>, src: String, filename: String) {
    let out = (|| -> Result<PathBuf, String> {
        let (bytes, mime) = resolve_image(app, &src)?;
        let dir = downloads_dir();
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let name = clean_image_name(&filename, &mime, "opencode_share");
        let path = dir.join(&name);
        fs::write(&path, &bytes).map_err(|e| e.to_string())?;
        Ok(path)
    })();
    match out {
        Ok(path) => { let _ = quiet("explorer.exe").args(["/select,", &path.to_string_lossy()]).spawn(); }
        Err(e) => app.emit("media_saved", json!({"ok": false, "error": e})),
    }
}

fn cache_media(app: &Arc<App>, id: String, src: String, filename: String) {
    let uid = app.uid();
    let ev = match resolve_image(app, &src) {
        Ok((bytes, mime)) => {
            let dir = app.files_dir(&uid).join("media");
            let _ = fs::create_dir_all(&dir);
            let name = clean_image_name(&filename, &mime, "image");
            let out = dir.join(&name);
            match fs::write(&out, &bytes) {
                Ok(_) => json!({"id": id, "ok": true, "path": out.to_string_lossy(), "name": name, "url": format!("/_media/?path={}", url_encode(&out.to_string_lossy()))}),
                Err(e) => json!({"id": id, "ok": false, "error": e.to_string()}),
            }
        }
        Err(e) => json!({"id": id, "ok": false, "error": e}),
    };
    app.emit("media_cached", ev);
}

// ---------------------------------------------------------------- предпросмотр

fn prepare_preview(app: &Arc<App>, uid: &str, raw: &str) -> String {
    let cache = app.cache_dir(uid).join("preview");
    let _ = fs::remove_dir_all(&cache);
    let _ = fs::create_dir_all(&cache);
    let p = raw.trim();
    let mut target = if p.is_empty() || p == "." || p == "./" { app.host_path(uid, "/root") }
        else if p.starts_with('/') && Path::new(p).exists() { PathBuf::from(p) }
        else {
            let guest = if p.starts_with('/') { p.to_string() } else { format!("/root/{}", p) };
            app.host_path(uid, &guest)
        };
    if !target.exists() || (target.is_dir() && !target.join("index.html").exists()) {
        let search = if target.is_dir() && target.exists() { target.clone() } else { target.parent().map(|x| x.to_path_buf()).unwrap_or_else(|| app.host_path(uid, "/root")) };
        if let Some(best) = find_html(&search, 4) { target = best; }
    }
    let base = if target.is_dir() { target.clone() } else { target.parent().map(|x| x.to_path_buf()).unwrap_or_else(|| target.clone()) };
    let entry = if target.is_file() { target.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| "index.html".into()) } else { "index.html".to_string() };
    if let Ok(rd) = fs::read_dir(&base) {
        for e in rd.flatten() {
            let src = e.path();
            let rel = src.strip_prefix(&base).unwrap_or(&src).to_path_buf();
            let dst = cache.join(&rel);
            if src.is_dir() { let _ = fs::create_dir_all(&dst); }
            else if src.metadata().map(|m| m.len() < 12_000_000).unwrap_or(false) { if let Some(par)=dst.parent(){let _=fs::create_dir_all(par);} let _=fs::copy(&src, &dst); }
        }
    }
    let entry_file = cache.join(&entry);
    if !entry_file.exists() {
        let _ = fs::write(&entry_file, format!("<!doctype html><html><head><meta charset='utf-8'><title>Предпросмотр</title></head><body style='background:#0d0d0f;color:#eee;font-family:sans-serif;padding:24px'><h2>Встроенный веб-предпросмотр</h2><p style='color:#888'>В папке {} нет файлов проекта.</p></body></html>", base.display()));
    }
    entry
}

fn find_html(dir: &Path, depth: usize) -> Option<PathBuf> {
    if depth == 0 { return None; }
    let mut best: Option<(PathBuf, std::time::SystemTime)> = None;
    if let Ok(rd) = fs::read_dir(dir) {
        for e in rd.flatten() {
            let p = e.path();
            if p.is_dir() { if let Some(b) = find_html(&p, depth - 1) { let t = fs::metadata(&b).and_then(|m| m.modified()).unwrap_or(std::time::UNIX_EPOCH); if best.as_ref().map(|(_,bt)| t > *bt).unwrap_or(true) { best = Some((b, t)); } } }
            else if p.extension().map(|x| x.eq_ignore_ascii_case("html") || x.eq_ignore_ascii_case("htm")).unwrap_or(false) {
                let t = fs::metadata(&p).and_then(|m| m.modified()).unwrap_or(std::time::UNIX_EPOCH);
                if best.as_ref().map(|(_,bt)| t > *bt).unwrap_or(true) { best = Some((p, t)); }
            }
        }
    }
    best.map(|(p,_)| p)
}

// ---------------------------------------------------------------- SSE-клиенты UI

fn chime_pcm(kind: &str) -> (Vec<u8>, u32) {
    let tones: &[(f64, usize, usize)] = match kind {
        "done" => &[(659.25, 260, 0), (880.0, 520, 0)],
        "action" => &[(784.0, 110, 30), (1046.5, 280, 0)],
        "quota" => &[(587.33, 150, 30), (493.88, 320, 0)],
        _ => &[(523.25, 180, 0)],
    };
    let sr = 44100usize;
    let total: usize = tones.iter().map(|(_, d, g)| d + g).sum();
    let mut pcm = vec![0i16; sr * total / 1000];
    let mut off = 0usize;
    for (f, dur, gap) in tones {
        let n = sr * dur / 1000;
        let attack = (sr as f64 * 0.028) as usize;
        let decay = 4.2 / n as f64;
        for i in 0..n {
            if off + i >= pcm.len() { break; }
            let t = i as f64 / sr as f64;
            let w = (2.0 * std::f64::consts::PI * f * t).sin() + 0.16 * (4.0 * std::f64::consts::PI * f * t).sin();
            let env = if i < attack { i as f64 / attack as f64 } else { -((i - attack) as f64 * decay).exp() };
            pcm[off + i] = (w * env * 3800.0).clamp(-32767.0, 32767.0) as i16;
        }
        off += n + sr * gap / 1000;
    }
    let mut bytes = Vec::with_capacity(pcm.len() * 2);
    for v in pcm { bytes.extend_from_slice(&v.to_le_bytes()); }
    (bytes, sr as u32)
}

fn beep(app: &Arc<App>, kind: &str) {
    if app.vc.load(std::sync::atomic::Ordering::Relaxed) { return; }
    let (pcm, rate) = chime_pcm(kind);
    app.emit("_ld", json!({"channel": "chime", "payload": {"b64": b64(&pcm), "rate": rate}}));
}

fn notify_event(app: &Arc<App>, kind: &str, title: &str, text: &str) {
    if app.vc.load(std::sync::atomic::Ordering::Relaxed) { return; }
    let flag = { app.prefs.lock().unwrap_or_else(|e| e.into_inner()).flag(&format!("snd_{}", kind), true) };
    if !flag { return; }
    beep(app, kind);
    if let Some(w) = app.win.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
        let _ = w.request_user_attention(Some(tauri::UserAttentionType::Informational));
    }
    let _ = (title, text);
}

fn core_path_of(app: &App) -> PathBuf {
    let cp = app.prefs.lock().unwrap_or_else(|e| e.into_inner()).get("corePath");
    if !cp.is_empty() && Path::new(&cp).exists() { PathBuf::from(cp) } else { app.core_exe.clone() }
}

fn apply_app_update(app: Arc<App>) {
    thread::spawn(move || {
        let res = (|| -> Result<(), String> {
            let r = ureq::get("https://api.github.com/repos/lovereplit-bit/liry-code-releases/releases/latest")
                .set("User-Agent", "Liry-Code").timeout(Duration::from_secs(20)).call().map_err(|e| e.to_string())?;
            let v: Value = r.into_json().map_err(|e| e.to_string())?;
            let mut url = String::new();
            let mut name = String::new();
            if let Some(assets) = v["assets"].as_array() {
                for a in assets {
                    let n = a["name"].as_str().unwrap_or("");
                    if n.starts_with("Liry-Code-PC-") && n.ends_with(".exe") && !n.contains("Setup") {
                        url = a["browser_download_url"].as_str().unwrap_or("").to_string();
                        name = n.to_string();
                        break;
                    }
                }
            }
            if url.is_empty() { return Err("Нет сборки для обновления".into()); }
            let dst = std::env::temp_dir().join(&name);
            let resp = ureq::get(&url).timeout(Duration::from_secs(900)).call().map_err(|e| e.to_string())?;
            let total: u64 = resp.header("Content-Length").and_then(|s| s.parse().ok()).unwrap_or(0);
            let mut reader = resp.into_reader();
            let mut f = fs::File::create(&dst).map_err(|e| e.to_string())?;
            let mut buf = [0u8; 65536];
            let mut done: u64 = 0;
            let mut last: u64 = 0;
            loop {
                let n = reader.read(&mut buf).map_err(|e| e.to_string())?;
                if n == 0 { break; }
                f.write_all(&buf[..n]).map_err(|e| e.to_string())?;
                done += n as u64;
                if total > 0 && done * 100 / total != last { last = done * 100 / total; app.emit("update", json!({"pct": last, "what": "app"})); }
            }
            drop(f);
            let _ = Command::new(&dst).spawn();
            if let Some(h) = app.handle.lock().unwrap_or_else(|e| e.into_inner()).clone() { h.exit(0); }
            Ok(())
        })();
        if let Err(e) = res { app.emit("update", json!({"error": e})); }
    });
}

fn apply_core_update(app: Arc<App>) {
    thread::spawn(move || {
        let res = (|| -> Result<(), String> {
            let r = ureq::get("https://api.github.com/repos/anomalyco/opencode/releases?per_page=100")
                .set("User-Agent", "Liry-Code").timeout(Duration::from_secs(20)).call().map_err(|e| e.to_string())?;
            let v: Value = r.into_json().map_err(|e| e.to_string())?;
            let mut tag = String::new();
            if let Some(arr) = v.as_array() {
                for it in arr {
                    let t = it["tag_name"].as_str().unwrap_or("");
                    if !it["prerelease"].as_bool().unwrap_or(false) && !it["draft"].as_bool().unwrap_or(false) && t.starts_with("v1.") { tag = t.to_string(); break; }
                }
            }
            if tag.is_empty() { return Err("Нет релиза v1.x".into()); }
            let dir = app.data_dir.join("core-update");
            let _ = fs::create_dir_all(&dir);
            let zip = dir.join("opencode.zip");
            let url = format!("https://github.com/anomalyco/opencode/releases/download/{}/opencode-windows-x64.zip", tag);
            let resp = ureq::get(&url).timeout(Duration::from_secs(900)).call().map_err(|e| e.to_string())?;
            let total: u64 = resp.header("Content-Length").and_then(|s| s.parse().ok()).unwrap_or(0);
            let mut reader = resp.into_reader();
            let mut f = fs::File::create(&zip).map_err(|e| e.to_string())?;
            let mut buf = [0u8; 65536];
            let mut done: u64 = 0; let mut last: u64 = 0;
            loop {
                let n = reader.read(&mut buf).map_err(|e| e.to_string())?;
                if n == 0 { break; }
                f.write_all(&buf[..n]).map_err(|e| e.to_string())?;
                done += n as u64;
                if total > 0 && done * 100 / total != last { last = done * 100 / total; app.emit("update", json!({"pct": last, "what": "core"})); }
            }
            drop(f);
            let _ = quiet("C:\\Windows\\System32\\tar.exe").args(["-xf", &zip.to_string_lossy(), "-C", &dir.to_string_lossy()]).output();
            let _ = fs::remove_file(&zip);
            let bin = dir.join("opencode.exe");
            if !bin.exists() { return Err("opencode.exe не найден в архиве".into()); }
            let _ = fs::write(dir.join("version"), &tag);
            { let mut p = app.prefs.lock().unwrap_or_else(|e| e.into_inner()); p.put("corePath", bin.to_string_lossy().to_string()); p.put("coreTag", tag.clone()); }
            app.emit("update", json!({"coreDone": tag}));
            app.core.lock().unwrap_or_else(|e| e.into_inner()).ready = false;
            app.emit("server", json!({"ready": false}));
            stop_active_server(&app);
            let uid = app.uid();
            start_server(app.clone(), uid);
            Ok(())
        })();
        if let Err(e) = res { app.emit("update", json!({"error": e})); }
    });
}

fn sha256_hex(data: &[u8]) -> String {
    // мини-SHA-256 (FIPS 180-4), чтобы не тянуть лишний крейт
    const K: [u32; 64] = [
        0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
        0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
        0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
        0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
        0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
        0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
        0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
        0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];
    let mut h: [u32; 8] = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
    let mut msg = data.to_vec();
    let bitlen = (data.len() as u64) * 8;
    msg.push(0x80);
    while msg.len() % 64 != 56 { msg.push(0); }
    msg.extend_from_slice(&bitlen.to_be_bytes());
    for chunk in msg.chunks(64) {
        let mut w = [0u32; 64];
        for i in 0..16 { w[i] = u32::from_be_bytes([chunk[i*4], chunk[i*4+1], chunk[i*4+2], chunk[i*4+3]]); }
        for i in 16..64 {
            let s0 = w[i-15].rotate_right(7) ^ w[i-15].rotate_right(18) ^ (w[i-15] >> 3);
            let s1 = w[i-2].rotate_right(17) ^ w[i-2].rotate_right(19) ^ (w[i-2] >> 10);
            w[i] = w[i-16].wrapping_add(s0).wrapping_add(w[i-7]).wrapping_add(s1);
        }
        let (mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh) = (h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7]);
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let t1 = hh.wrapping_add(s1).wrapping_add(ch).wrapping_add(K[i]).wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let t2 = s0.wrapping_add(maj);
            hh = g; g = f; f = e; e = d.wrapping_add(t1); d = c; c = b; b = a; a = t1.wrapping_add(t2);
        }
        h[0]=h[0].wrapping_add(a); h[1]=h[1].wrapping_add(b); h[2]=h[2].wrapping_add(c); h[3]=h[3].wrapping_add(d);
        h[4]=h[4].wrapping_add(e); h[5]=h[5].wrapping_add(f); h[6]=h[6].wrapping_add(g); h[7]=h[7].wrapping_add(hh);
    }
    h.iter().map(|x| format!("{:08x}", x)).collect()
}

fn lm_fetch(app: &Arc<App>, id: &str, gen: u64, dst: &Path, url: &str, sha: &str, label: &str) -> Result<(), String> {
    if dst.exists() {
        let data = fs::read(dst).map_err(|e| e.to_string())?;
        if sha.is_empty() || sha256_hex(&data) == sha { return Ok(()); }
    }
    let part = dst.with_extension("part");
    let mut have: u64 = fs::metadata(&part).map(|m| m.len()).unwrap_or(0);
    let mut req = ureq::get(url).timeout(Duration::from_secs(3600));
    if have > 0 { req = req.set("Range", &format!("bytes={}-", have)); }
    let resp = req.call().map_err(|e| e.to_string())?;
    let status = resp.status();
    if have > 0 && status != 206 { have = 0; let _ = fs::remove_file(&part); }
    let total: u64 = resp.header("Content-Length").and_then(|s| s.parse().ok()).unwrap_or(0) + have;
    let mut reader = resp.into_reader();
    let mut f = fs::OpenOptions::new().create(true).append(true).open(&part).map_err(|e| e.to_string())?;
    let mut buf = [0u8; 65536];
    let mut got = have;
    let mut last = 0u64;
    loop {
        if app.lm_gen.load(std::sync::atomic::Ordering::Relaxed) != gen { return Err("загрузка отменена".into()); }
        let n = reader.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 { break; }
        f.write_all(&buf[..n]).map_err(|e| e.to_string())?;
        got += n as u64;
        let pct = if total > 0 { got * 100 / total } else { 0 };
        if pct / 2 != last / 2 {
            last = pct;
            app.emit("local_model", json!({"id": id, "state": "loading", "message": label, "done": got, "total": total}));
        }
    }
    drop(f);
    if !sha.is_empty() {
        let data = fs::read(&part).map_err(|e| e.to_string())?;
        if sha256_hex(&data) != sha { let _ = fs::remove_file(&part); return Err("Файл повреждён при загрузке, попробуйте ещё раз.".into()); }
    }
    fs::rename(&part, dst).map_err(|e| e.to_string())?;
    Ok(())
}

fn local_model_run(app: Arc<App>, id: String, kind: String, extra: Vec<String>) {
    // стоп-предыдущая
    if kind == "stop" { return local_model_stop(&app); }
    local_model_stop(&app);
    let gen = app.lm_gen.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
    thread::spawn(move || {
        let uid = app.uid();
        let dir = app.home(&uid).join(".liry").join("models");
        let _ = fs::create_dir_all(&dir);
        let report = |state: &str, message: &str, key: Option<&str>| {
            let mut o = json!({"id": id, "state": state, "message": message});
            if let Some(k) = key { o["key"] = json!(k); }
            app.emit("local_model", o);
        };
        let builtin: Option<(&str, &str, &str)> = match kind.as_str() {
            "coder" => Some(("coder.gguf", "https://huggingface.co/Qwen/Qwen2.5-Coder-0.5B-Instruct-GGUF/resolve/ebb2015119c907b064c512bf053e945850b5875f/qwen2.5-coder-0.5b-instruct-q4_k_m.gguf", "1d9614638d18024d0fbb36575a15f1302a3adf044df10345688ec4f6e1c4ff32")),
            "qwen" => Some(("qwen.gguf", "https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF/resolve/91cad51170dc346986eccefdc2dd33a9da36ead9/qwen2.5-1.5b-instruct-q4_k_m.gguf", "6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e")),
            "sd" => Some(("sd.gguf", "https://huggingface.co/second-state/stable-diffusion-v1-5-GGUF/resolve/031b5f5df991f511b3f5fa8fed6d99048ababb69/stable-diffusion-v1-5-pruned-emaonly-Q4_0.gguf", "b8944e9fe0b69b36ae1b5bb0185b3a7b8ef14347fe0fa9af6c64c4829022261f")),
            _ => None,
        };
        let (gguf_name, url, sha) = if let Some(b) = builtin {
            (b.0.to_string(), b.1.to_string(), b.2.to_string())
        } else if (kind == "hf" || kind == "sdhf") && extra.len() >= 3 {
            (format!("{}-{}", &extra[2][..12.min(extra[2].len())], extra[1]), format!("https://huggingface.co/{}/resolve/main/{}", extra[0], extra[1]), extra[2].clone())
        } else {
            report("error", "Неизвестная модель", None);
            return;
        };
        let dst = dir.join(&gguf_name);
        if let Err(e) = lm_fetch(&app, &id, gen, &dst, &url, &sha, "Модель") {
            report("error", &e, None);
            return;
        }
        if kind == "sd" || kind == "sdhf" {
            report("image", "", None);
            return;
        }
        // движок llama.cpp
        let eng_dir = dir.join("llama-b13559");
        let server = eng_dir.join("llama-server.exe");
        if !server.exists() {
            let zip = dir.join("llama-b13559-bin-win-cpu-x64.zip");
            if let Err(e) = lm_fetch(&app, &id, gen, &zip, "https://github.com/ggml-org/llama.cpp/releases/download/b13559/llama-b13559-bin-win-cpu-x64.zip", "", "Движок") {
                report("error", &e, None);
                return;
            }
            let _ = quiet("C:\\Windows\\System32\\tar.exe").args(["-xf", &zip.to_string_lossy(), "-C", &eng_dir.to_string_lossy()]).output();
            let _ = fs::remove_file(&zip);
        }
        // llama-server лежит в подпапке llama-b13559-bin-win-cpu-x64/
        let exe = if server.exists() { server.clone() } else {
            fs::read_dir(&eng_dir).ok().and_then(|rd| rd.flatten().map(|e| e.path().join("llama-server.exe")).find(|p| p.exists())).unwrap_or(server.clone())
        };
        if !exe.exists() { report("error", "llama-server.exe не найден после распаковки", None); return; }
        let key: String = (0..16).map(|_| format!("{:02x}", rand::random::<u8>())).collect();
        report("loading", "Запускаю модель", None);
        let child = quiet(&exe)
            .args(["-m", &dst.to_string_lossy(), "--host", "127.0.0.1", "--port", "18592", "--alias", &kind, "--api-key", &key, "-c", "16384", "-np", "1", "--jinja"])
            .current_dir(&eng_dir).stdout(Stdio::null()).stderr(Stdio::null()).stdin(Stdio::null()).spawn();
        match child {
            Ok(c) => { *app.lm.lock().unwrap_or_else(|e| e.into_inner()) = Some(c); }
            Err(e) => { report("error", &format!("llama-server: {}", e), None); return; }
        }
        for _ in 0..180 {
            if app.lm_gen.load(std::sync::atomic::Ordering::Relaxed) != gen { return; }
            let ok = ureq::get("http://127.0.0.1:18592/health").set("Authorization", &format!("Bearer {}", key)).timeout(Duration::from_secs(2)).call().is_ok();
            if ok { report("ready", "", Some(&key)); return; }
            let exited = { app.lm.lock().unwrap_or_else(|e| e.into_inner()).as_mut().map(|c| c.try_wait().ok().flatten().is_some()).unwrap_or(true) };
            if exited { report("error", "llama-server завершился при запуске", None); return; }
            thread::sleep(Duration::from_secs(1));
        }
        report("error", "Не удалось запустить локальную модель за три минуты.", None);
    });
}

fn local_model_stop(app: &Arc<App>) {
    app.lm_gen.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    if let Some(mut c) = app.lm.lock().unwrap_or_else(|e| e.into_inner()).take() { let _ = c.kill(); let _ = c.wait(); }
}

// ---------------------------------------------------------------- main

// ---------------------------------------------------------------- HTTP-сервер (std, без tiny_http)

fn mime_of(path: &str) -> &'static str {
    match path.rsplit('.').next().unwrap_or("").to_ascii_lowercase().as_str() {
        "html" | "htm" => "text/html; charset=utf-8",
        "css" => "text/css",
        "js" | "mjs" => "application/javascript",
        "json" => "application/json",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "svg" => "image/svg+xml",
        "ico" => "image/x-icon",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        "ttf" => "font/ttf",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "wasm" => "application/wasm",
        _ => "application/octet-stream",
    }
}

fn reason(code: u16) -> &'static str {
    match code { 200 => "OK", 204 => "No Content", 404 => "Not Found", 405 => "Method Not Allowed", _ => "Error" }
}

fn respond(mut out: std::net::TcpStream, code: u16, ctype: &str, body: &[u8]) -> std::io::Result<()> {
    let head = format!(
        "HTTP/1.1 {} {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nCache-Control: no-cache\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n",
        code, reason(code), ctype, body.len()
    );
    out.write_all(head.as_bytes())?;
    out.write_all(body)?;
    out.flush()
}

fn serve(app: Arc<App>, listener: std::net::TcpListener) {
    for stream in listener.incoming().flatten() {
        let app = app.clone();
        thread::spawn(move || { let _ = handle_conn(app, stream); });
    }
}

fn handle_conn(app: Arc<App>, stream: std::net::TcpStream) -> std::io::Result<()> {
    stream.set_read_timeout(Some(Duration::from_secs(60)))?;
    let mut reader = std::io::BufReader::new(stream.try_clone()?);
    let mut line = String::new();
    reader.read_line(&mut line)?;
    let mut parts = line.split_whitespace();
    let method = parts.next().unwrap_or("").to_string();
    let target = parts.next().unwrap_or("/").to_string();
    let mut content_length = 0usize;
    loop {
        let mut h = String::new();
        if reader.read_line(&mut h)? == 0 { break; }
        if h == "\r\n" || h == "\n" || h.is_empty() { break; }
        let lower = h.to_ascii_lowercase();
        if let Some(v) = lower.strip_prefix("content-length:") { content_length = v.trim().parse().unwrap_or(0); }
    }
    let mut body = vec![0u8; content_length.min(64 * 1024 * 1024)];
    if !body.is_empty() { reader.read_exact(&mut body)?; }
    let body = String::from_utf8_lossy(&body).to_string();

    let (path, query) = match target.split_once('?') { Some((p, q)) => (p.to_string(), q.to_string()), None => (target.clone(), String::new()) };

    if method == "POST" {
        match path.as_str() {
            "/_rpc/claim" => {
                let key: String = (0..24).map(|_| format!("{:02x}", rand::random::<u8>())).collect();
                *app.rpc_key.lock().unwrap_or_else(|e| e.into_inner()) = key.clone();
                let methods = ["state","start","restartServer","resetConfig","readLog","isOnline","ls","fs","readText","writeText","cfgRead","cfgWrite","copy","pasteText","openLink","openApp","signIn","signInGuest","signInEmail","signOut","setFlag","notify","testSound","setVoiceChatActive","setImmersive","insets","immersiveOn","setTheme","minimize","http","extHttp","drop","sseStart","sseStop","wsOpen","wsSend","wsClose","preparePreview","pickFile","pickPath","ttsSelect","ttsStatus","ttsPrepare","ttsSpeak","ttsStop","ttsDelete","startVoiceInput","stopVoiceInput","cancelVoiceInput","localModel","checkUpdates","applyAppUpdate","applyCoreUpdate","cacheMediaImage","saveMediaImage","shareImage","share","install","resetInstall","grant"];
                let out = json!({"key": key, "methods": methods.to_vec()}).to_string();
                respond(stream, 200, "application/json", out.as_bytes())
            }
            "/_rpc/run" => {
                let v: Value = serde_json::from_str(&body).unwrap_or(json!({}));
                let key = v["key"].as_str().unwrap_or("").to_string();
                let valid = { let k = app.rpc_key.lock().unwrap_or_else(|e| e.into_inner()); !k.is_empty() && *k == key };
                let out = if !valid { "{}".to_string() } else {
                    let name = v["name"].as_str().unwrap_or("");
                    let args: Vec<Value> = v["args"].as_array().cloned().unwrap_or_default();
                    let res = rpc(&app, name, &args);
                    json!({"v": res}).to_string()
                };
                respond(stream, 200, "application/json", out.as_bytes())
            }
            "/_rpc/log" => {
                // журнал рендерера (ошибки JS) → startup.log рядом с prefs.json
                let f = app.data_dir.join("startup.log");
                let line = format!("{} renderer: {}\n", chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ"), body.replace(['\r', '\n'], " "));
                use std::io::Write as _;
                if let Ok(mut fh) = fs::OpenOptions::new().create(true).append(true).open(&f) {
                    let _ = fh.write_all(line.as_bytes());
                }
                respond(stream, 200, "application/json", b"{}")
            }
            "/_rpc/ld" => {
                let v: Value = serde_json::from_str(&body).unwrap_or(json!({}));
                let ch = v["channel"].as_str().unwrap_or("");
                let mut reply: Vec<u8> = b"{}".to_vec();
                match ch {
                    "win:kbd" => {
                        let lang = switch_layout(&app);
                        reply = format!(r#"{{"lang":"{}"}}"#, lang).into_bytes();
                    }
                    "win:lang" => {
                        let lang = current_layout_lang(&app);
                        reply = format!(r#"{{"lang":"{}"}}"#, lang).into_bytes();
                    }
                    "win:maximize" | "win:minimize" | "win:close" | "win:drag" | "win:fullscreen" => win_ctl(&app, ch),
                    "win:resize" => { win_resize(&app, v["payload"]["dir"].as_str().unwrap_or("")); }
                    "tts:started" => {
                        let gen = v["payload"]["gen"].as_u64().unwrap_or(0);
                        let id = v["payload"]["id"].as_u64().unwrap_or(0);
                        if app.tts.lock().unwrap_or_else(|e| e.into_inner()).gen == gen { app.emit("tts_chunk", json!({"id": id})); }
                    }
                    "tts:done" => { app.emit("tts_level", json!({"level": 0.0})); app.emit("tts_state", json!({"state": "idle"})); }
                    "log" => {
                        // диагностика из preload/desktop.js (каналы окна, сборка панелей)
                        let kind = v["payload"]["kind"].as_str().unwrap_or("ld");
                        let detail = v["payload"]["detail"].as_str().unwrap_or("");
                        let line = format!("{} {}: {}\n", chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ"), kind, detail.replace(['\r', '\n'], " "));
                        use std::io::Write as _;
                        if let Ok(mut fh) = fs::OpenOptions::new().create(true).append(true).open(app.data_dir.join("startup.log")) {
                            let _ = fh.write_all(line.as_bytes());
                        }
                    }
                    "voice:pcm" => { asr_pcm(&app, v["payload"].as_str().unwrap_or("")); }
                    _ => {}
                }
                respond(stream, 200, "application/json", &reply)
            }
            _ => respond(stream, 404, "text/plain", b"not found"),
        }
    } else if path == "/_events" {
        sse_stream(app, stream)
    } else if path == "/_win/close" { win_ctl(&app, "win:close"); respond(stream, 200, "text/plain", b"ok") }
    else if path == "/_win/max" { win_ctl(&app, "win:maximize"); respond(stream, 200, "text/plain", b"ok") }
    else if path == "/_win/min" { win_ctl(&app, "win:minimize"); respond(stream, 200, "text/plain", b"ok") }
    else {
        match static_response(&app, &path, &query) {
            Some((bytes, ctype)) => respond(stream, 200, &ctype, &bytes),
            None => respond(stream, 404, "text/plain; charset=utf-8", "not found".as_bytes()),
        }
    }
}

/// SSE: события из Rust в UI. Свой стриминг — tiny_http здесь ждал EOF и не отдавал ничего.
fn sse_stream(app: Arc<App>, mut out: std::net::TcpStream) -> std::io::Result<()> {
    out.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-cache\r\nAccess-Control-Allow-Origin: *\r\nConnection: keep-alive\r\n\r\n")?;
    out.write_all(b"retry: 1500\n\n")?;
    out.flush()?;
    let (tx, rx): (Sender<String>, Receiver<String>) = mpsc::channel();
    app.subs.lock().unwrap_or_else(|e| e.into_inner()).push(tx);
    loop {
        match rx.recv_timeout(Duration::from_secs(25)) {
            Ok(line) => { if out.write_all(line.as_bytes()).is_err() || out.flush().is_err() { break; } }
            Err(mpsc::RecvTimeoutError::Timeout) => { if out.write_all(b": ping\n\n").is_err() { break; } let _ = out.flush(); }
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        }
    }
    Ok(())
}

fn win_ctl(app: &Arc<App>, ch: &str) {
    if let Some(w) = app.win.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
        match ch {
            "win:maximize" => { if w.is_maximized().unwrap_or(false) { let _ = w.unmaximize(); } else { let _ = w.maximize(); } }
            "win:minimize" => { let _ = w.minimize(); }
            "win:close" => { let _ = w.close(); }
            "win:drag" => { let _ = w.start_dragging(); }
            "win:fullscreen" => { let _ = w.set_fullscreen(!w.is_fullscreen().unwrap_or(false)); }
            _ => {}
        }
    }
}

/// Переключение раскладки: читаем системный кейбинд смены раскладки пользователя
/// (HKCU\Keyboard Layout\Toggle: 1=Alt+Shift, 2=Ctrl+Shift, 3=`) и эмулируем
/// именно его нажатие — Windows переключает раскладку так же, как по клавишам,
/// независимо от того, какой кейбинд настроен у пользователя.
fn layout_toggle_hotkey() -> u32 {
    #[cfg(windows)]
    unsafe {
        #[link(name = "advapi32")]
        extern "system" {
            fn RegGetValueA(hkey: isize, lpsubkey: *const u8, lpvalue: *const u8, dwflags: u32, pdwtype: *mut u32, pvdata: *mut u8, pcbdata: *mut u32) -> i32;
        }
        const HKEY_CURRENT_USER: isize = 0x80000001;
        const RRF_RT_REG_DWORD: u32 = 0x0002;
        let sub = b"Keyboard Layout\\Toggle\0";
        let name = b"Toggle\0";
        let mut val: u32 = 1;
        let mut size: u32 = 4;
        if RegGetValueA(HKEY_CURRENT_USER, sub.as_ptr(), name.as_ptr(), RRF_RT_REG_DWORD, std::ptr::null_mut(), &mut val as *mut u32 as *mut u8, &mut size) == 0 && (1..=3).contains(&val) {
            val
        } else {
            1
        }
    }
    #[cfg(not(windows))]
    { 1 }
}

/// Журнал переключения раскладки — видно, какой этап сработал.
fn kbd_log(app: &Arc<App>, msg: &str) {
    use std::io::Write as _;
    let line = format!("{} kbd: {}\n", chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ"), msg);
    if let Ok(mut fh) = fs::OpenOptions::new().create(true).append(true).open(app.data_dir.join("startup.log")) {
        let _ = fh.write_all(line.as_bytes());
    }
}

/// Текущий язык раскладки потока ввода (для синхронизации кнопки РУ с реальностью:
/// юзер может менять раскладку своим системным кейбиндом — кнопка должна это видеть).
fn current_layout_lang(app: &Arc<App>) -> String {
    #[cfg(windows)]
    unsafe {
        #[repr(C)]
        struct RECT { left: i32, top: i32, right: i32, bottom: i32 }
        #[repr(C)]
        struct GUITHREADINFO {
            cb_size: u32, flags: u32,
            hwnd_active: isize, hwnd_focus: isize, hwnd_capture: isize,
            hwnd_menu_owner: isize, hwnd_move_size: isize, hwnd_caret: isize,
            rc_caret: RECT,
        }
        #[link(name = "user32")]
        extern "system" {
            fn GetKeyboardLayout(idthread: u32) -> isize;
            fn GetWindowThreadProcessId(hwnd: isize, lpdwidprocess: *mut u32) -> u32;
            fn GetGUIThreadInfo(idthread: u32, lpgui: *mut GUITHREADINFO) -> i32;
        }
        let hwnd: isize = match app.win.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
            Some(w) => w.hwnd().map(|h| h.0 as isize).unwrap_or(0),
            None => 0,
        };
        if hwnd == 0 { return "en".into(); }
        let mut pid: u32 = 0;
        let tid = GetWindowThreadProcessId(hwnd, &mut pid);
        let mut gi = GUITHREADINFO { cb_size: std::mem::size_of::<GUITHREADINFO>() as u32, flags: 0, hwnd_active: 0, hwnd_focus: 0, hwnd_capture: 0, hwnd_menu_owner: 0, hwnd_move_size: 0, hwnd_caret: 0, rc_caret: RECT { left: 0, top: 0, right: 0, bottom: 0 } };
        GetGUIThreadInfo(tid, &mut gi);
        let fh = if gi.hwnd_focus != 0 { gi.hwnd_focus } else { hwnd };
        let mut fpid: u32 = 0;
        let ftid = GetWindowThreadProcessId(fh, &mut fpid);
        let hkl = GetKeyboardLayout(ftid);
        kbd_log(app, &format!("winlang: tid={} fh={} ftid={} hkl={:#x}", tid, fh, ftid, hkl));
        if ((hkl & 0xFFFF) as u32) & 0xFF == 0x19 { "ru".into() } else { "en".into() }
    }
    #[cfg(not(windows))]
    { "en".to_string() }
}

fn switch_layout(app: &Arc<App>) -> String {
    #[cfg(windows)]
    unsafe {
        #[repr(C)]
        struct RECT { left: i32, top: i32, right: i32, bottom: i32 }
        #[repr(C)]
        struct GUITHREADINFO {
            cb_size: u32, flags: u32,
            hwnd_active: isize, hwnd_focus: isize, hwnd_capture: isize,
            hwnd_menu_owner: isize, hwnd_move_size: isize, hwnd_caret: isize,
            rc_caret: RECT,
        }
        #[link(name = "user32")]
        extern "system" {
            fn GetKeyboardLayoutList(nbuff: i32, lplist: *mut isize) -> i32;
            fn GetKeyboardLayout(idthread: u32) -> isize;
            fn GetWindowThreadProcessId(hwnd: isize, lpdwidprocess: *mut u32) -> u32;
            fn keybd_event(bvk: u8, bscan: u8, dwflags: u32, dwextrainfo: u32);
            fn PostMessageW(hwnd: isize, msg: u32, wparam: usize, lparam: isize) -> i32;
            fn GetGUIThreadInfo(idthread: u32, lpgui: *mut GUITHREADINFO) -> i32;
            fn GetCurrentThreadId() -> u32;
            fn AttachThreadInput(idattach: u32, idattachto: u32, fattach: i32) -> i32;
            fn ActivateKeyboardLayout(hkl: isize, flags: u32) -> isize;
        }
        const WM_INPUTLANGCHANGEREQUEST: u32 = 0x0050;
        const KEYEVENTF_KEYUP: u32 = 2;
        const VK_MENU: u8 = 0x14;
        const VK_SHIFT: u8 = 0x10;
        const VK_CONTROL: u8 = 0x11;
        const VK_OEM_3: u8 = 0xC0; // клавиша ` / ~
        const VK_LWIN: u8 = 0x5B;
        const VK_SPACE: u8 = 0x20;
        const KLF_ACTIVATE: u32 = 0x0001;
        let hwnd: isize = match app.win.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
            Some(w) => w.hwnd().map(|h| h.0 as isize).unwrap_or(0),
            None => 0,
        };
        if hwnd == 0 { kbd_log(app, "no hwnd"); return "en".into(); }
        let mut pid: u32 = 0;
        let tid = GetWindowThreadProcessId(hwnd, &mut pid);
        let n = GetKeyboardLayoutList(0, std::ptr::null_mut());
        if n <= 1 { return "en".into(); } // одна раскладка — переключать не на что
        let mut list = vec![0isize; n as usize];
        GetKeyboardLayoutList(n, list.as_mut_ptr());
        let before = GetKeyboardLayout(tid);
        // фокусное окно WebView2 и его поток — ввод живёт там, раскладка берётся из него
        let mut gi = GUITHREADINFO { cb_size: std::mem::size_of::<GUITHREADINFO>() as u32, flags: 0, hwnd_active: 0, hwnd_focus: 0, hwnd_capture: 0, hwnd_menu_owner: 0, hwnd_move_size: 0, hwnd_caret: 0, rc_caret: RECT { left: 0, top: 0, right: 0, bottom: 0 } };
        GetGUIThreadInfo(tid, &mut gi);
        let focus_hwnd = if gi.hwnd_focus != 0 { gi.hwnd_focus } else { hwnd };
        let mut fpid: u32 = 0;
        let focus_tid = GetWindowThreadProcessId(focus_hwnd, &mut fpid);
        let before_f = GetKeyboardLayout(focus_tid);
        // следующая раскладка по кругу — от текущей в потоке ввода
        let idx = list.iter().position(|&h| h == before_f)
            .map(|i| (i + 1) % list.len())
            .unwrap_or_else(|| list.iter().position(|&h| h != before_f).unwrap_or(0));
        let next = list[idx];
        let changed = |a: isize, b: isize, af: isize, bf: isize| a != b || af != bf;
        let lang_of = |h: isize| if ((h & 0xFFFF) as u32) & 0xFF == 0x19 { "ru" } else { "en" };
        let toggle = layout_toggle_hotkey();
        // этап 0: если вызов пришёл от перехвата РЕАЛЬНОГО нажатия кейбинда (pcboot Ctrl+Shift),
        // система уже могла переключить раскладку сама — тогда второй раз не дёргаем
        std::thread::sleep(std::time::Duration::from_millis(120));
        let pre_f = GetKeyboardLayout(focus_tid);
        if pre_f != before_f {
            kbd_log(app, &format!("toggle={} beforeF={:#x} stage=0(os) afterF={:#x} lang={}", toggle, before_f, pre_f, lang_of(pre_f)));
            return lang_of(pre_f).to_string();
        }
        // этап 1: системный кейбинд пользователя из реестра
        match toggle {
            2 => {
                keybd_event(VK_CONTROL, 0, 0, 0);
                keybd_event(VK_SHIFT, 0, 0, 0);
                keybd_event(VK_SHIFT, 0, KEYEVENTF_KEYUP, 0);
                keybd_event(VK_CONTROL, 0, KEYEVENTF_KEYUP, 0);
            }
            3 => {
                keybd_event(VK_OEM_3, 0, 0, 0);
                keybd_event(VK_OEM_3, 0, KEYEVENTF_KEYUP, 0);
            }
            _ => {
                keybd_event(VK_MENU, 0, 0, 0);
                keybd_event(VK_SHIFT, 0, 0, 0);
                keybd_event(VK_SHIFT, 0, KEYEVENTF_KEYUP, 0);
                keybd_event(VK_MENU, 0, KEYEVENTF_KEYUP, 0);
            }
        }
        std::thread::sleep(std::time::Duration::from_millis(90));
        let mut after = GetKeyboardLayout(tid);
        let mut after_f = GetKeyboardLayout(focus_tid);
        let mut stage = 0;
        if !changed(after, before, after_f, before_f) {
            // этап 2: штатный запрос смены раскладки фокусному окну ввода
            stage = 2;
            PostMessageW(focus_hwnd, WM_INPUTLANGCHANGEREQUEST, 0, next);
            std::thread::sleep(std::time::Duration::from_millis(120));
            after = GetKeyboardLayout(tid);
            after_f = GetKeyboardLayout(focus_tid);
        }
        if !changed(after, before, after_f, before_f) {
            // этап 3: приклеить input-состояние к потоку фокусного окна и активировать
            stage = 3;
            let srv = GetCurrentThreadId();
            AttachThreadInput(srv, focus_tid, 1);
            ActivateKeyboardLayout(next, KLF_ACTIVATE);
            AttachThreadInput(srv, focus_tid, 0);
            std::thread::sleep(std::time::Duration::from_millis(120));
            after = GetKeyboardLayout(tid);
            after_f = GetKeyboardLayout(focus_tid);
        }
        if !changed(after, before, after_f, before_f) {
            // этап 4: Win+Space — есть у всех на Win10/11
            stage = 4;
            keybd_event(VK_LWIN, 0, 0, 0);
            keybd_event(VK_SPACE, 0, 0, 0);
            keybd_event(VK_SPACE, 0, KEYEVENTF_KEYUP, 0);
            keybd_event(VK_LWIN, 0, KEYEVENTF_KEYUP, 0);
            std::thread::sleep(std::time::Duration::from_millis(250));
            after = GetKeyboardLayout(tid);
            after_f = GetKeyboardLayout(focus_tid);
        }
        // авторитетна раскладка потока ввода; главный поток может всегда держать свою
        let fin = after_f;
        kbd_log(app, &format!("toggle={} before={:#x} beforeF={:#x} next={:#x} stage={} after={:#x} afterF={:#x} lang={}", toggle, before, before_f, next, stage, after, after_f, lang_of(fin)));
        lang_of(fin).to_string()
    }
    #[cfg(not(windows))]
    { "en".to_string() }
}

fn win_resize(app: &Arc<App>, dir: &str) {
    // у WebviewWindow нет start_resize_dragging, поэтому тянем край окна сами:
    // пока зажата ЛКМ — двигаем/меняем размер окна по смещению курсора от точки нажатия
    let d = dir.to_uppercase();
    let Some(w) = app.win.lock().unwrap_or_else(|e| e.into_inner()).clone() else { return };
    thread::spawn(move || {
        #[cfg(windows)]
        unsafe {
            use std::ffi::c_void;
            #[repr(C)] struct POINT { x: i32, y: i32 }
            #[link(name = "user32")]
            extern "system" {
                fn GetCursorPos(p: *mut POINT) -> i32;
                fn GetAsyncKeyState(vk: i32) -> i16;
                fn SetWindowPos(h: *mut c_void, after: *mut c_void, x: i32, y: i32, cx: i32, cy: i32, flags: u32) -> i32;
            }
            let Ok(h) = w.hwnd() else { return };
            let hwnd = h.0 as *mut c_void;
            if hwnd.is_null() { return; }
            let mut start = POINT { x: 0, y: 0 };
            if GetCursorPos(&mut start) == 0 { return; }
            let ox = w.outer_position().map(|p| p.x).unwrap_or(0);
            let oy = w.outer_position().map(|p| p.y).unwrap_or(0);
            let ow = w.outer_size().map(|s| s.width as i32).unwrap_or(1280);
            let oh = w.outer_size().map(|s| s.height as i32).unwrap_or(820);
            let (min_w, min_h) = (1024i32, 640i32);
            let (mut lx, mut ly, mut lw, mut lh) = (ox, oy, ow, oh);
            loop {
                if GetAsyncKeyState(1) & 0x8000u16 as i16 == 0 { break; } // VK_LBUTTON отпущена
                let mut p = POINT { x: 0, y: 0 };
                if GetCursorPos(&mut p) == 0 { break; }
                let dx = p.x - start.x;
                let dy = p.y - start.y;
                let (mut nx, mut ny, mut nw, mut nh) = (ox, oy, ow, oh);
                if d.contains('E') { nw = (ow + dx).max(min_w); }
                if d.contains('S') { nh = (oh + dy).max(min_h); }
                if d.contains('W') { nw = (ow - dx).max(min_w); nx = ox + (ow - nw); }
                if d.contains('N') { nh = (oh - dy).max(min_h); ny = oy + (oh - nh); }
                if (nx, ny, nw, nh) != (lx, ly, lw, lh) {
                    lx = nx; ly = ny; lw = nw; lh = nh;
                    // SWP_NOZORDER | SWP_NOACTIVATE
                    SetWindowPos(hwnd, std::ptr::null_mut(), lx, ly, lw, lh, 0x0004 | 0x0010);
                }
                thread::sleep(Duration::from_millis(12));
            }
        }
        #[cfg(not(windows))]
        { let _ = (w, d); }
    });
}

// ======================== голосовой ввод (sherpa-onnx, офлайн, C API) ========================
// Порт SpeechRecognizer из Electron-порта (asr.js/asr-worker.js), но без сборки нативных
// крейтов: готовые DLL sherpa-onnx грузятся в рантайме через libloading, поэтому не нужен
// libclang/сборка sherpa-rs. Модель — ru-vosk (zipformer int8) из resources/asr.
// PCM 16 кГц моно приходит из рендерера (desktop.js) по каналу voice:pcm (base64).
use std::ffi::c_void;

const ASR_RATE: i32 = 16000;

#[repr(C)]
struct ShTransducer { encoder: *const std::os::raw::c_char, decoder: *const std::os::raw::c_char, joiner: *const std::os::raw::c_char }
#[repr(C)]
struct ShParaformer { encoder: *const std::os::raw::c_char, decoder: *const std::os::raw::c_char }
#[repr(C)]
struct ShOneModel { model: *const std::os::raw::c_char }
#[repr(C)]
struct ShOnlineModelConfig {
    transducer: ShTransducer,
    paraformer: ShParaformer,
    zipformer2_ctc: ShOneModel,
    tokens: *const std::os::raw::c_char,
    num_threads: i32,
    provider: *const std::os::raw::c_char,
    debug: i32,
    model_type: *const std::os::raw::c_char,
    modeling_unit: *const std::os::raw::c_char,
    bpe_vocab: *const std::os::raw::c_char,
    tokens_buf: *const std::os::raw::c_char,
    tokens_buf_size: i32,
    nemo_ctc: ShOneModel,
    t_one_ctc: ShOneModel,
}
#[repr(C)]
struct ShFeatureConfig { sample_rate: i32, feature_dim: i32 }
#[repr(C)]
struct ShCtcFstDecoderConfig { graph: *const std::os::raw::c_char, max_active: i32 }
#[repr(C)]
struct ShHomophoneReplacerConfig { dict_dir: *const std::os::raw::c_char, lexicon: *const std::os::raw::c_char, rule_fsts: *const std::os::raw::c_char }
#[repr(C)]
struct ShOnlineRecognizerConfig {
    feat_config: ShFeatureConfig,
    model_config: ShOnlineModelConfig,
    decoding_method: *const std::os::raw::c_char,
    max_active_paths: i32,
    enable_endpoint: i32,
    rule1_min_trailing_silence: f32,
    rule2_min_trailing_silence: f32,
    rule3_min_utterance_length: f32,
    hotwords_file: *const std::os::raw::c_char,
    hotwords_score: f32,
    ctc_fst_decoder_config: ShCtcFstDecoderConfig,
    rule_fsts: *const std::os::raw::c_char,
    rule_fars: *const std::os::raw::c_char,
    blank_penalty: f32,
    hotwords_buf: *const std::os::raw::c_char,
    hotwords_buf_size: i32,
    hr: ShHomophoneReplacerConfig,
}
#[repr(C)]
struct ShOnlineResult {
    text: *const std::os::raw::c_char,
    tokens: *const std::os::raw::c_char,
    tokens_arr: *const *const std::os::raw::c_char,
    timestamps: *mut f32,
    count: i32,
    json: *const std::os::raw::c_char,
}

type FnCreate = unsafe extern "C" fn(*const ShOnlineRecognizerConfig) -> *mut c_void;
type FnDestroy = unsafe extern "C" fn(*mut c_void);
type FnCreateStream = unsafe extern "C" fn(*const c_void) -> *mut c_void;
type FnStreamDestroy = unsafe extern "C" fn(*mut c_void);
type FnAccept = unsafe extern "C" fn(*const c_void, i32, *const f32, i32);
type FnReady = unsafe extern "C" fn(*const c_void, *const c_void) -> i32;
type FnDecode = unsafe extern "C" fn(*const c_void, *const c_void);
type FnResult = unsafe extern "C" fn(*const c_void, *const c_void) -> *mut ShOnlineResult;
type FnDestroyResult = unsafe extern "C" fn(*mut ShOnlineResult);
type FnEndpoint = unsafe extern "C" fn(*const c_void, *const c_void) -> i32;
type FnReset = unsafe extern "C" fn(*const c_void, *const c_void);
type FnInputFinished = unsafe extern "C" fn(*const c_void);

struct SherpaApi {
    _ort: libloading::Library, // свой onnxruntime 1.24: в System32 лежит старый (Windows ML 1.17)
    _lib: libloading::Library,
    create_recognizer: FnCreate,
    destroy_recognizer: FnDestroy,
    create_stream: FnCreateStream,
    destroy_stream: FnStreamDestroy,
    accept_waveform: FnAccept,
    is_ready: FnReady,
    decode: FnDecode,
    get_result: FnResult,
    destroy_result: FnDestroyResult,
    is_endpoint: FnEndpoint,
    reset: FnReset,
    input_finished: FnInputFinished,
}

struct AsrState {
    api: Option<SherpaApi>,
    rec: *mut c_void,
    stream: *mut c_void,
    active: bool,
    last_rms: Option<std::time::Instant>,
    last_partial: String,
}
impl Default for AsrState {
    fn default() -> Self { Self { api: None, rec: std::ptr::null_mut(), stream: std::ptr::null_mut(), active: false, last_rms: None, last_partial: String::new() } }
}
unsafe impl Send for AsrState {}
impl Drop for AsrState {
    fn drop(&mut self) {
        if let Some(api) = self.api.take() {
            unsafe {
                if !self.stream.is_null() { (api.destroy_stream)(self.stream); self.stream = std::ptr::null_mut(); }
                if !self.rec.is_null() { (api.destroy_recognizer)(self.rec); self.rec = std::ptr::null_mut(); }
            }
            // api (и DLL) выгружаются только после освобождения потока и распознавателя
        }
    }
}

fn asr_load_api() -> Result<SherpaApi, String> {
    let dir = resources_dir().join("asr").join("sherpa");
    // порядок важен: сначала свой onnxruntime по полному пути, потом C API sherpa
    let ort = unsafe { libloading::Library::new(dir.join("onnxruntime.dll")) }
        .map_err(|e| format!("Не найден onnxruntime.dll для распознавания речи: {}", e))?;
    let lib = unsafe { libloading::Library::new(dir.join("sherpa-onnx-c-api.dll")) }
        .map_err(|e| format!("Не найден sherpa-onnx-c-api.dll: {}", e))?;
    unsafe {
        macro_rules! sym {
            ($n:literal, $t:ty) => {{
                let s: libloading::Symbol<$t> = lib.get($n).map_err(|e| format!("{}: {}", stringify!($n), e))?;
                *s
            }};
        }
        Ok(SherpaApi {
            create_recognizer: sym!(b"SherpaOnnxCreateOnlineRecognizer", FnCreate),
            destroy_recognizer: sym!(b"SherpaOnnxDestroyOnlineRecognizer", FnDestroy),
            create_stream: sym!(b"SherpaOnnxCreateOnlineStream", FnCreateStream),
            destroy_stream: sym!(b"SherpaOnnxDestroyOnlineStream", FnStreamDestroy),
            accept_waveform: sym!(b"SherpaOnnxOnlineStreamAcceptWaveform", FnAccept),
            is_ready: sym!(b"SherpaOnnxIsOnlineStreamReady", FnReady),
            decode: sym!(b"SherpaOnnxDecodeOnlineStream", FnDecode),
            get_result: sym!(b"SherpaOnnxGetOnlineStreamResult", FnResult),
            destroy_result: sym!(b"SherpaOnnxDestroyOnlineRecognizerResult", FnDestroyResult),
            is_endpoint: sym!(b"SherpaOnnxOnlineStreamIsEndpoint", FnEndpoint),
            reset: sym!(b"SherpaOnnxOnlineStreamReset", FnReset),
            input_finished: sym!(b"SherpaOnnxOnlineStreamInputFinished", FnInputFinished),
            _ort: ort,
            _lib: lib,
        })
    }
}

fn asr_ensure_engine(st: &mut AsrState) -> Result<(), String> {
    if st.api.is_none() { st.api = Some(asr_load_api()?); }
    if st.rec.is_null() {
        let dir = resources_dir().join("asr").join("ru-vosk");
        let files: Vec<std::ffi::CString> = [
            dir.join("encoder.int8.onnx"), dir.join("decoder.onnx"), dir.join("joiner.int8.onnx"), dir.join("tokens.txt"),
        ].iter().map(|p| {
            if !p.exists() { return Err(format!("Не найден файл модели распознавания: {}", p.display())); }
            std::ffi::CString::new(p.to_string_lossy().as_bytes()).map_err(|_| "Путь модели содержит NUL".to_string())
        }).collect::<Result<_, _>>()?;
        let dec = std::ffi::CString::new("modified_beam_search").unwrap();
        let cpu = std::ffi::CString::new("cpu").unwrap();
        let empty = std::ffi::CString::new("").unwrap();
        let cfg = ShOnlineRecognizerConfig {
            feat_config: ShFeatureConfig { sample_rate: ASR_RATE, feature_dim: 80 },
            model_config: ShOnlineModelConfig {
                transducer: ShTransducer { encoder: files[0].as_ptr(), decoder: files[1].as_ptr(), joiner: files[2].as_ptr() },
                paraformer: ShParaformer { encoder: empty.as_ptr(), decoder: empty.as_ptr() },
                zipformer2_ctc: ShOneModel { model: empty.as_ptr() },
                tokens: files[3].as_ptr(),
                num_threads: 2,
                provider: cpu.as_ptr(),
                debug: 0,
                model_type: empty.as_ptr(),
                modeling_unit: empty.as_ptr(),
                bpe_vocab: empty.as_ptr(),
                tokens_buf: empty.as_ptr(),
                tokens_buf_size: 0,
                nemo_ctc: ShOneModel { model: empty.as_ptr() },
                t_one_ctc: ShOneModel { model: empty.as_ptr() },
            },
            decoding_method: dec.as_ptr(),
            max_active_paths: 4,
            enable_endpoint: 1,
            rule1_min_trailing_silence: 2.4,
            rule2_min_trailing_silence: 0.6,
            rule3_min_utterance_length: 20.0,
            hotwords_file: empty.as_ptr(),
            hotwords_score: 1.5,
            ctc_fst_decoder_config: ShCtcFstDecoderConfig { graph: empty.as_ptr(), max_active: 0 },
            rule_fsts: empty.as_ptr(),
            rule_fars: empty.as_ptr(),
            blank_penalty: 0.0,
            hotwords_buf: empty.as_ptr(),
            hotwords_buf_size: 0,
            hr: ShHomophoneReplacerConfig { dict_dir: empty.as_ptr(), lexicon: empty.as_ptr(), rule_fsts: empty.as_ptr() },
        };
        let api = st.api.as_ref().unwrap();
        let rec = unsafe { (api.create_recognizer)(&cfg) };
        if rec.is_null() { return Err("Не удалось загрузить модель распознавания речи".into()); }
        st.rec = rec;
    }
    if st.stream.is_null() {
        let api = st.api.as_ref().unwrap();
        let s = unsafe { (api.create_stream)(st.rec) };
        if s.is_null() { return Err("Не удалось открыть поток распознавания".into()); }
        st.stream = s;
    }
    Ok(())
}

fn asr_result_text(api: &SherpaApi, rec: *mut c_void, stream: *mut c_void) -> String {
    unsafe {
        let r = (api.get_result)(rec, stream);
        if r.is_null() { return String::new(); }
        let mut out = String::new();
        if !(*r).text.is_null() {
            out = std::ffi::CStr::from_ptr((*r).text).to_string_lossy().trim().to_string();
        }
        (api.destroy_result)(r);
        out
    }
}

fn asr_start(app: &Arc<App>, _lang: &str) {
    // распознаём любой язык одной офлайн-моделью (ru-vosk): раньше при английском
    // интерфейсе мост просто отказывал — поэтому «говорю привет и ничего»
    let mut st = app.asr.lock().unwrap_or_else(|e| e.into_inner());
    if let Err(e) = asr_ensure_engine(&mut st) {
        drop(st);
        app.emit("voice_error", json!({"message": e}));
        return;
    }
    st.active = true;
    st.last_partial.clear();
    drop(st);
    app.emit("_ld", json!({"channel": "voice_capture_start", "payload": {"lang": "ru"}}));
    app.emit("voice_state", json!({"state": "ready"}));
}

fn asr_pcm(app: &Arc<App>, b64data: &str) {
    let mut st = app.asr.lock().unwrap_or_else(|e| e.into_inner());
    if !st.active || st.stream.is_null() || st.rec.is_null() { return; }
    if !st.api.is_some() { return; }
    let bytes = match base64::engine::general_purpose::STANDARD.decode(b64data) { Ok(b) => b, Err(_) => return };
    if bytes.len() < 2 { return; }
    let mut samples: Vec<f32> = Vec::with_capacity(bytes.len() / 2);
    let mut sumsq = 0f64;
    for ch in bytes.chunks_exact(2) {
        let v = i16::from_le_bytes([ch[0], ch[1]]);
        sumsq += (v as f64) * (v as f64);
        samples.push(v as f32 / 32768.0);
    }
    let n = samples.len();
    let now = std::time::Instant::now();
    let mut emit_rms: Option<f32> = None;
    if st.last_rms.map(|t| now.duration_since(t).as_millis() >= 55).unwrap_or(true) {
        st.last_rms = Some(now);
        let rms = (sumsq / n as f64).sqrt() / 32768.0;
        emit_rms = Some(((rms / 4.0) as f32).clamp(0.0, 1.0));
    }
    let (rec, stream) = (st.rec, st.stream);
    let api = st.api.as_ref().unwrap();
    unsafe {
        (api.accept_waveform)(stream, ASR_RATE, samples.as_ptr(), n as i32);
        while (api.is_ready)(rec, stream) != 0 { (api.decode)(rec, stream); }
    }
    let endpoint = unsafe { (api.is_endpoint)(rec, stream) != 0 };
    let text = asr_result_text(api, rec, stream);
    if endpoint { unsafe { (api.reset)(rec, stream); } }
    let changed = !text.is_empty() && text != st.last_partial;
    if changed || endpoint { st.last_partial = if endpoint { String::new() } else { text.clone() }; }
    drop(st);
    if let Some(l) = emit_rms { app.emit("voice_rms", json!({"level": l})); }
    if changed {
        app.emit("voice_partial", json!({"text": text}));
    }
    if endpoint && !text.is_empty() {
        app.emit("voice", json!({"text": text, "final": true}));
        app.emit("voice_state", json!({"state": "done"}));
    }
}

fn asr_stop(app: &Arc<App>) {
    let mut st = app.asr.lock().unwrap_or_else(|e| e.into_inner());
    st.active = false;
    let mut text = String::new();
    if !st.stream.is_null() && !st.rec.is_null() {
        if let Some(api) = st.api.as_ref() {
            unsafe {
                (api.input_finished)(st.stream);
                while (api.is_ready)(st.rec, st.stream) != 0 { (api.decode)(st.rec, st.stream); }
            }
            text = asr_result_text(api, st.rec, st.stream);
            unsafe { (api.reset)(st.rec, st.stream); }
        }
    }
    drop(st);
    app.emit("_ld", json!({"channel": "voice_capture_stop", "payload": {}}));
    if !text.is_empty() { app.emit("voice", json!({"text": text, "final": true})); }
    app.emit("voice_state", json!({"state": "done"}));
}

fn asr_cancel(app: &Arc<App>) {
    let mut st = app.asr.lock().unwrap_or_else(|e| e.into_inner());
    st.active = false;
    if !st.stream.is_null() && !st.rec.is_null() {
        if let Some(api) = st.api.as_ref() { unsafe { (api.reset)(st.rec, st.stream); } }
    }
    drop(st);
    app.emit("_ld", json!({"channel": "voice_capture_stop", "payload": {}}));
    app.emit("voice_state", json!({"state": "idle"}));
}

/// Статика UI, /_resp, /_preview (со storage-shim), /_media.
fn static_response(app: &Arc<App>, path: &str, query: &str) -> Option<(Vec<u8>, String)> {
    let uid = app.uid();
    let dec = url_decode(path);
    if let Some(id) = dec.strip_prefix("/_resp/") {
        let id: String = id.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '.' || *c == '_' || *c == '-').collect();
        let f = app.cache_dir(&uid).join("resp").join(id);
        return fs::read(&f).ok().map(|b| (b, "application/octet-stream".to_string()));
    }
    if let Some(rel) = dec.strip_prefix("/_preview/") {
        let f = app.cache_dir(&uid).join("preview").join(rel);
        if !f.exists() { return None; }
        let mut data = fs::read(&f).ok()?;
        if rel.ends_with(".html") || rel.ends_with(".htm") {
            let mut html = String::from_utf8_lossy(&data).to_string();
            let shim = "<script>(function(){function m(){var d=Object.create(null);return{getItem:function(k){return k in d?d[k]:null},setItem:function(k,v){d[k]=String(v)},removeItem:function(k){delete d[k]},clear:function(){d=Object.create(null)},key:function(i){return Object.keys(d)[i]||null},get length(){return Object.keys(d).length}}};['localStorage','sessionStorage'].forEach(function(n){try{window[n].length}catch(e){try{Object.defineProperty(window,n,{value:m(),configurable:true})}catch(_){}}})})()</script>";
            if let Some(pos) = html.find('>') { html.insert_str(pos + 1, shim); }
            data = html.into_bytes();
        }
        return Some((data, mime_of(&f.to_string_lossy()).to_string()));
    }
    if dec == "/_media/" {
        let mut raw = String::new();
        for pair in query.split('&') { if let Some(v) = pair.strip_prefix("path=") { raw = url_decode(v); } }
        let f = app.resolve_any(&uid, &raw);
        let data = fs::read(&f).ok()?;
        return Some((data, mime_of(&f.to_string_lossy()).to_string()));
    }
    let rel = if dec == "/" || dec == "/index.html" { "index.html".to_string() } else { dec.trim_start_matches('/').to_string() };
    let f = app.ui_dir.join(&rel);
    if !f.starts_with(&app.ui_dir) || !f.is_file() { return None; }
    let data = fs::read(&f).ok()?;
    Some((data, mime_of(&rel).to_string()))
}

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            let data_dir = app.path().app_data_dir().unwrap_or_else(|_| dirs_home().join("Liry Code"));
            let _ = fs::create_dir_all(&data_dir);
            let res = resources_dir();
            let ui_dir = if res.join("ui").exists() { res.join("ui") } else {
                PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("app").join("src").join("main").join("assets").join("ui")
            };
            let core_exe = if res.join("core").join("opencode.exe").exists() { res.join("core").join("opencode.exe") }
                else { PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("desktop").join("core").join("opencode.exe") };
            let prefs = Prefs::load(&data_dir);
            let st = Arc::new(App {
                data_dir: data_dir.clone(),
                ui_dir: ui_dir.clone(),
                core_exe,
                prefs: Mutex::new(prefs),
                core: Mutex::new(CoreState { child: None, port: 0, password: String::new(), ready: false, error: None, running: false }),
                subs: Mutex::new(Vec::new()),
                rpc_key: Mutex::new(String::new()),
                win: Mutex::new(None),
                handle: Mutex::new(None),
                tts: Mutex::new(TtsState { gen: 0, selected: "irina".into(), last_id: 0 }),
                vc: std::sync::atomic::AtomicBool::new(false),
                lm: Mutex::new(None),
                lm_gen: std::sync::atomic::AtomicU64::new(0),
                asr: Mutex::new(AsrState::default()),
                sse_gen: std::sync::atomic::AtomicU64::new(0),
            });

            // локальный UI-сервер (std): SSE стримится без ожидания EOF.
            // Порт стабильный (prefs "uiport"): origin постоянный, значит localStorage
            // (ник, кэш чатов, настройки UI) переживает перезапуск приложения.
            let (listener, port) = {
                let saved: u16 = st.prefs.lock().unwrap_or_else(|e| e.into_inner()).get("uiport").parse().unwrap_or(0);
                let mut bound = None;
                if saved != 0 {
                    if let Ok(l) = std::net::TcpListener::bind(("127.0.0.1", saved)) {
                        let p = l.local_addr().map(|a| a.port()).unwrap_or(saved);
                        bound = Some((l, p));
                    }
                }
                match bound {
                    Some(x) => x,
                    None => {
                        let l = std::net::TcpListener::bind("127.0.0.1:0").map_err(|e| format!("ui server: {}", e))?;
                        let p = l.local_addr().map_err(|e| e.to_string())?.port();
                        st.prefs.lock().unwrap_or_else(|e| e.into_inner()).put("uiport", p.to_string());
                        (l, p)
                    }
                }
            };
            let st2 = st.clone();
            thread::spawn(move || serve(st2, listener));

            // окно
            let url = tauri::WebviewUrl::External(format!("http://127.0.0.1:{}/index.html", port).parse().unwrap());
            let win = tauri::WebviewWindowBuilder::new(app, "main", url)
                .title("Liry Code")
                .decorations(false)
                .maximized(true)
                .inner_size(1280.0, 820.0)
                .min_inner_size(1024.0, 640.0)
                .build()?;
            *st.win.lock().unwrap_or_else(|e| e.into_inner()) = Some(win);
            *st.handle.lock().unwrap_or_else(|e| e.into_inner()) = Some(app.handle().clone());

            // фоновый watchdog: одно событие 'server' каждые 5с, пока ядро готово
            let st3 = st.clone();
            thread::spawn(move || loop {
                thread::sleep(Duration::from_secs(5));
                let ready = { st3.core.lock().unwrap_or_else(|e| e.into_inner()).ready };
                if ready { st3.emit("server", json!({"ready": true})); }
            });
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Liry Code");
}
