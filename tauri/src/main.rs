// Liry Code для Windows x64 на Tauri v2: нативное окно WebView2 + Rust-бэкенд.
// Бэкенд: локальный UI-сервер (статика, /_resp, /_preview, /_media, /_events SSE),
// синхронный мост /_rpc (замена window.OCG из Electron/Android), запуск и надзор
// за ядром opencode serve, прокси HTTP/SSE/WebSocket к ядру, файлы и профили.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use base64::Engine as _;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::io::{Read, Write};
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
}

type WsMap = Mutex<HashMap<String, Sender<tungstenite::Message>>>;
fn ws_map() -> &'static WsMap {
    static X: std::sync::OnceLock<WsMap> = std::sync::OnceLock::new();
    X.get_or_init(|| Mutex::new(HashMap::new()))
}

impl App {
    fn uid(&self) -> String {
        let mut p = self.prefs.lock().unwrap();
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
        let mut subs = self.subs.lock().unwrap();
        subs.retain(|tx| tx.send(line.clone()).is_ok());
    }

    fn core_auth(&self) -> String {
        let c = self.core.lock().unwrap();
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
        let mut c = app.core.lock().unwrap();
        if c.running { return; }
        c.running = true;
        c.error = None;
        c.ready = false;
    }
    thread::spawn(move || {
        let mut attempt = 0;
        while attempt < 4 {
            stop_active_server(&app);
            let (port, password) = {
                let mut p = app.prefs.lock().unwrap();
                let saved: u16 = p.get("port").parse().unwrap_or(0);
                let port = if saved != 0 && port_free(saved) { saved } else { let np = pick_free_port(); p.put("port", np.to_string()); np };
                let mut pw = p.get("pw");
                if pw.is_empty() { pw = (0..48).map(|_| format!("{:02x}", rand::random::<u8>())).collect(); p.put("pw", pw.clone()); }
                (port, pw)
            };
            {
                let mut c = app.core.lock().unwrap();
                c.port = port; c.password = password.clone(); c.ready = false; c.error = None;
            }
            let home = app.home(&uid);
            let _ = fs::create_dir_all(home.join("bin"));
            let _ = fs::create_dir_all(home.join("tmp"));
            ensure_defaults(&app, &uid);
            let log_path = app.files_dir(&uid).join("server.log");
            let _ = fs::create_dir_all(log_path.parent().unwrap());
            let log = fs::File::create(&log_path).ok();
            let child = Command::new(&app.core_exe)
                .arg("serve").arg("--hostname").arg("127.0.0.1").arg("--port").arg(port.to_string())
                .current_dir(&home)
                .env_clear()
                .env("SYSTEMROOT", std::env::var("SYSTEMROOT").unwrap_or_default())
                .env("PATH", format!("{};{}", home.join("bin").display(), std::env::var("PATH").unwrap_or_default()))
                .env("HOME", &home)
                .env("USERPROFILE", &home)
                .env("XDG_CONFIG_HOME", home.join(".config"))
                .env("XDG_DATA_HOME", home.join(".local").join("share"))
                .env("XDG_CACHE_HOME", home.join(".cache"))
                .env("TMP", home.join("tmp"))
                .env("TEMP", home.join("tmp"))
                .env("OPENCODE_SERVER_USERNAME", "opencode")
                .env("OPENCODE_SERVER_PASSWORD", &password)
                .env("OPENCODE_DISABLE_AUTOUPDATE", "1")
                .env("OPENCODE_DISABLE_PRUNE", "1")
                .env("DISABLE_TELEMETRY", "1")
                .env("DO_NOT_TRACK", "1")
                .stdout(log.as_ref().map(|f| f.try_clone().unwrap_or_else(|_| log.as_ref().unwrap().try_clone().unwrap())).map(Stdio::from).unwrap_or(Stdio::null()))
                .stderr(Stdio::null())
                .stdin(Stdio::null())
                .spawn();
            let child = match child {
                Ok(c) => c,
                Err(e) => { set_error(&app, format!("Не удалось запустить ядро: {}", e)); break; }
            };
            app.core.lock().unwrap().child = Some(child);
            let ok = wait_ready(&app, port, &password, Duration::from_secs(180));
            if ok {
                app.core.lock().unwrap().ready = true;
                app.emit("server", json!({"ready": true}));
                app.emit("ready", json!({}));
                loop {
                    thread::sleep(Duration::from_millis(800));
                    let exited = { app.core.lock().unwrap().child.as_mut().map(|c| c.try_wait().ok().flatten().is_some()).unwrap_or(true) };
                    if exited { break; }
                }
                app.core.lock().unwrap().ready = false;
                app.emit("server", json!({"ready": false}));
                attempt = 0;
            } else {
                let err = app.core.lock().unwrap().error.clone();
                if err.is_none() { set_error(&app, "Ядро не ответило за отведённое время".into()); }
                stop_active_server(&app);
                attempt += 1;
            }
        }
        let mut c = app.core.lock().unwrap();
        c.running = false;
        if !c.ready && c.error.is_none() { c.error = Some("Не удалось запустить сервер".into()); }
        let err = c.error.clone();
        drop(c);
        if let Some(e) = err { app.emit("boot", json!({"error": e})); }
    });
}

fn set_error(app: &App, msg: String) {
    app.core.lock().unwrap().error = Some(msg);
    app.emit("boot", json!({"error": app.core.lock().unwrap().error.clone().unwrap_or_default()}));
}

fn stop_active_server(app: &App) {
    let child = { app.core.lock().unwrap().child.take() };
    if let Some(mut c) = child {
        let _ = c.kill();
        let _ = c.wait();
    }
}

fn wait_ready(app: &App, port: u16, password: &str, timeout: Duration) -> bool {
    let auth = format!("Basic {}", b64(format!("opencode:{}", password).as_bytes()));
    let t0 = Instant::now();
    while t0.elapsed() < timeout {
        let exited = { app.core.lock().unwrap().child.as_mut().map(|c| c.try_wait().ok().flatten().is_some()).unwrap_or(true) };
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
    let cfg = home.join(".config").join("opencode");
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

fn rpc(app: &Arc<App>, name: &str, args: &[Value]) -> Value {
    match name {
        "state" => {
            let uid = app.uid();
            let p = app.prefs.lock().unwrap();
            let c = app.core.lock().unwrap();
            let core_ver = std::fs::read_to_string(app.core_exe.parent().unwrap_or(Path::new(".")).join("version")).unwrap_or_default();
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
            app.core.lock().unwrap().ready = false;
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
            let f = app.home(&uid).join(".config").join("opencode").join("opencode.json");
            Value::String(fs::read_to_string(f).unwrap_or_default())
        }
        "cfgWrite" => {
            let uid = app.uid();
            let dir = app.home(&uid).join(".config").join("opencode");
            let _ = fs::create_dir_all(&dir);
            match fs::write(dir.join("opencode.json"), arg(args, 0)) {
                Ok(_) => Value::Object(json!({"ok": true}).as_object().unwrap().clone()),
                Err(e) => Value::Object(json!({"ok": false, "err": e.to_string()}).as_object().unwrap().clone()),
            }
        }
        "copy" => {
            let text = arg(args, 0);
            let _ = Command::new("powershell").args(["-NoProfile", "-Command", "Set-Clipboard -Value ([Console]::In.ReadToEnd())"])
                .stdin(Stdio::piped()).spawn().and_then(|mut c| {
                    if let Some(mut si) = c.stdin.take() { let _ = si.write_all(text.as_bytes()); }
                    c.wait()
                });
            Value::Null
        }
        "pasteText" => {
            let out = Command::new("powershell").args(["-NoProfile", "-Command", "Get-Clipboard -Raw"]).output();
            Value::String(out.map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string()).unwrap_or_default())
        }
        "openLink" | "openApp" => {
            let target = arg(args, 0);
            if !target.is_empty() {
                let _ = Command::new("cmd").args(["/C", "start", "", &target]).spawn();
            }
            Value::Bool(true)
        }
        "signInGuest" => {
            let fresh = args.get(0).and_then(|v| v.as_bool()).unwrap_or(false);
            let mut p = app.prefs.lock().unwrap();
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
            let mut p = app.prefs.lock().unwrap();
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
        "signOut" => { let mut p = app.prefs.lock().unwrap(); p.put("email",""); p.put("name",""); drop(p); app.emit("signedout", json!({})); Value::Null }
        "setFlag" => {
            let k = arg(args,0); let v = args.get(1).and_then(|x| x.as_bool()).unwrap_or(false);
            if ["snd_done","snd_action","snd_quota","noseccomp"].contains(&k.as_str()) { app.prefs.lock().unwrap().put_flag(&k, v); }
            Value::Null
        }
        "notify" | "testSound" => { let k = arg(args,0); let _ = k; Value::Null }
        "setVoiceChatActive" | "setImmersive" | "grant" | "setVoiceChatActiveDone" => Value::Null,
        "insets" => Value::String(json!({"t":0,"b":0,"l":0,"r":0,"kb":0}).to_string()),
        "immersiveOn" => Value::Bool(true),
        "setTheme" => {
            let dark = args.get(0).and_then(|v| v.as_bool()).unwrap_or(false);
            app.prefs.lock().unwrap().put("darkTheme", if dark {"1"} else {"0"});
            if let Some(w) = app.win.lock().unwrap().as_ref() { let _ = w.set_theme(if dark { Some(tauri::Theme::Dark) } else { Some(tauri::Theme::Light) }); }
            Value::Null
        }
        "minimize" => { if let Some(w) = app.win.lock().unwrap().as_ref() { let _ = w.minimize(); } Value::Null }
        "http" => { net_http(app.clone(), args); Value::Null }
        "extHttp" => { net_ext(app.clone(), args); Value::Null }
        "drop" => { let id = arg(args,0); let uid = app.uid(); let f = app.cache_dir(&uid).join("resp").join(id.replace(['/','\\'].as_ref(), "")); let _ = fs::remove_file(f); Value::Null }
        "sseStart" => { net_sse(app.clone()); Value::Null }
        "sseStop" => Value::Null,
        "wsOpen" => { net_ws(app.clone(), args); Value::Null }
        "wsSend" => { ws_send(app, arg(args,0), arg(args,1)); Value::Null }
        "wsClose" => { ws_close(app, arg(args,0)); Value::Null }
        "preparePreview" => {
            let uid = app.uid();
            let p = arg(args,0);
            let rel = prepare_preview(app, &uid, &p);
            Value::String(format!("/_preview/{}", rel))
        }
        "pickFile" | "pickPath" => Value::Null,
        "ttsSelect" => {
            let id = arg(args, 0);
            app.tts.lock().unwrap().selected = id.clone();
            if ["irina","edge","system"].contains(&id.as_str()) { tts_stop(app); }
            Value::Bool(true)
        }
        "ttsStatus" => Value::String(json!({"engine":"system","voice":"Системный голос","downloaded":true,"ready":true,"busy":false,"systemReady":true,"piperReady":false,"piperFailed":false,"edgeDown":true}).to_string()),
        "ttsPrepare" => { tts_prepare(app); Value::Null }
        "ttsStop" => { tts_stop(app); Value::Null }
        "ttsDelete" => { tts_stop(app); Value::Null }
        "ttsSpeak" => Value::Number(serde_json::Number::from(tts_speak(app, arg(args, 0), args.get(1).and_then(|v| v.as_f64()).unwrap_or(1.0)))),
        "startVoiceInput" | "stopVoiceInput" | "cancelVoiceInput" => { app.emit("voice_error", json!({"message": "Голосовой ввод на Tauri пока не подключён"})); Value::Null }
        "localModel" => { let id = arg(args,0); if id == "stop" {} Value::Null }
        "checkUpdates" => { check_updates(app.clone()); Value::Null }
        "applyAppUpdate" | "applyCoreUpdate" => Value::Null,
        "cacheMediaImage" => {
            let id = arg(args, 0); let src = arg(args, 1); let fname = arg(args, 2);
            let a2 = app.clone();
            thread::spawn(move || cache_media(&a2, id, src, fname));
            Value::Null
        }
        "saveMediaImage" => Value::Null,
        "shareImage" | "share" => Value::Null,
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
    let mut out = String::new();
    for &c in s.as_bytes() {
        match c {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' | b':' | b'\\' | b'/' => out.push(c as char),
            _ => out.push_str(&format!("%{:02X}", c)),
        }
    }
    out
}

fn net_http(app: Arc<App>, args: &[Value]) {
    let id = arg(args,0); let method = arg(args,1); let path = arg(args,2).to_uppercase(); let body = arg(args,3);
    let translated = translate_url(&app, &arg(args,2));
    let port = app.core.lock().unwrap().port;
    let auth = app.core_auth();
    thread::spawn(move || {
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
            Err(ureq::Error::Status(code, r)) => { let ct = r.header("Content-Type").unwrap_or("").to_string(); let mut bytes: Vec<u8> = Vec::new(); let _ = r.into_reader().read_to_end(&mut bytes); json!({"id": id, "status": code, "ct": ct, "body": String::from_utf8_lossy(&bytes)}) }
            Err(e) => json!({"id": id, "err": e.to_string()}),
        };
        app.emit("http", out);
    });
}

fn net_ext(app: Arc<App>, args: &[Value]) {
    let id = arg(args,0); let method = arg(args,1).to_uppercase(); let url = arg(args,2);
    let headers: Value = serde_json::from_str(&arg(args,3)).unwrap_or(json!({}));
    let body = arg(args,4);
    thread::spawn(move || {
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
    });
}

fn net_sse(app: Arc<App>) {
    let port = app.core.lock().unwrap().port;
    let auth = app.core_auth();
    thread::spawn(move || {
        loop {
            let url = format!("http://127.0.0.1:{}/global/event", port);
            match ureq::get(&url).set("Authorization", &auth).set("Accept", "text/event-stream").call() {
                Ok(r) => {
                    app.emit("sse", json!({"t": "open"}));
                    let reader = std::io::BufReader::new(r.into_reader());
                    use std::io::BufRead;
                    for line in reader.lines() {
                        match line {
                            Ok(l) => { if let Some(d) = l.strip_prefix("data:") { app.emit("sse", json!({"t": "data", "d": d.trim()})); } }
                            Err(_) => break,
                        }
                    }
                }
                Err(_) => {}
            }
            app.emit("sse", json!({"t": "close"}));
            if app.core.lock().unwrap().port == 0 { break; }
            thread::sleep(Duration::from_millis(1500));
        }
    });
}

fn net_ws(app: Arc<App>, args: &[Value]) {
    let id = arg(args, 0);
    let raw_path = arg(args, 1);
    let path = translate_url(&app, &raw_path);
    let port = app.core.lock().unwrap().port;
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
        ws_map().lock().unwrap().insert(id.clone(), tx);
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
        ws_map().lock().unwrap().remove(&id);
    });
}

fn ws_send(_app: &App, id: String, text: String) {
    if let Some(tx) = ws_map().lock().unwrap().get(&id) {
        let _ = tx.send(tungstenite::Message::Text(text.into()));
    }
}

fn ws_close(_app: &App, id: String) {
    if let Some(tx) = ws_map().lock().unwrap().remove(&id) {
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
    tts_status(app, "ready", "system", "Системный голос", None);
}

fn tts_speak(app: &Arc<App>, text: String, speed: f64) -> i64 {
    let t = text.trim().to_string();
    if t.is_empty() { return -1; }
    let (gen, id) = {
        let mut s = app.tts.lock().unwrap();
        s.last_id += 1;
        (s.gen, s.last_id)
    };
    tts_status(app, "ready", "system", "Системный голос", None);
    app.emit("tts_state", json!({"state": "speaking"}));
    app.emit("tts_chunk", json!({"id": id}));
    let app2 = app.clone();
    thread::spawn(move || {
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
        let ok = Command::new("powershell").args(["-NoProfile", "-EncodedCommand", &enc]).output().is_ok();
        let bytes = if ok { fs::read(&wav_path).unwrap_or_default() } else { Vec::new() };
        let _ = fs::remove_file(&wav_path);
        let cur_gen = { app2.tts.lock().unwrap().gen };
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
    { app.tts.lock().unwrap().gen += 1; }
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

fn cache_media(app: &Arc<App>, id: String, src: String, filename: String) {
    let uid = app.uid();
    let res = (|| -> Result<(Vec<u8>, String), String> {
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
    })();
    let ev = match res {
        Ok((bytes, mime)) => {
            let dir = app.files_dir(&uid).join("media");
            let _ = fs::create_dir_all(&dir);
            let safe: String = filename.chars().map(|c| if c.is_ascii_alphanumeric() || c == '.' || c == '_' || c == '-' { c } else { '_' }).collect();
            let ext = match mime.as_str() { "image/jpeg" => "jpg", "image/webp" => "webp", "image/gif" => "gif", "image/svg+xml" => "svg", _ => "png" };
            let base = if safe.is_empty() { format!("image_{}", now_ms()) } else { safe };
            let name = if base.contains('.') { base } else { format!("{}.{}", base, ext) };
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

struct ChanReader { rx: Receiver<String>, buf: Vec<u8>, pos: usize }

impl Read for ChanReader {
    fn read(&mut self, out: &mut [u8]) -> std::io::Result<usize> {
        if self.pos >= self.buf.len() {
            match self.rx.recv_timeout(Duration::from_secs(25)) {
                Ok(chunk) => { self.buf = chunk.into_bytes(); self.pos = 0; }
                Err(mpsc::RecvTimeoutError::Timeout) => { self.buf = b": ping\n\n".to_vec(); self.pos = 0; }
                Err(mpsc::RecvTimeoutError::Disconnected) => return Ok(0),
            }
        }
        let n = std::cmp::min(out.len(), self.buf.len() - self.pos);
        out[..n].copy_from_slice(&self.buf[self.pos..self.pos + n]);
        self.pos += n;
        Ok(n)
    }
}

// ---------------------------------------------------------------- main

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
            });

            // локальный UI-сервер
            let server = tiny_http::Server::http("127.0.0.1:0").map_err(|e| format!("ui server: {}", e))?;
            let port = server.server_addr().to_ip().map(|a| a.port()).unwrap_or(0);
            let st2 = st.clone();
            thread::spawn(move || serve(st2, server));

            // окно
            let url = tauri::WebviewUrl::External(format!("http://127.0.0.1:{}/index.html", port).parse().unwrap());
            let win = tauri::WebviewWindowBuilder::new(app, "main", url)
                .title("Liry Code")
                .inner_size(1280.0, 820.0)
                .min_inner_size(1024.0, 640.0)
                .build()?;
            *st.win.lock().unwrap() = Some(win);
            *st.handle.lock().unwrap() = Some(app.handle().clone());

            // фоновый watchdog: одно событие 'server' каждые 5с, пока ядро готово
            let st3 = st.clone();
            thread::spawn(move || loop {
                thread::sleep(Duration::from_secs(5));
                let ready = { st3.core.lock().unwrap().ready };
                if ready { st3.emit("server", json!({"ready": true})); }
            });
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Liry Code");
}

fn serve(app: Arc<App>, server: tiny_http::Server) {
    for mut req in server.incoming_requests() {
        let url = req.url().to_string();
        let path = url.split('?').next().unwrap_or("/").to_string();
        let method = req.method().clone();
        if method == tiny_http::Method::Post {
            let mut body = String::new();
            let _ = req.as_reader().read_to_string(&mut body);
            match path.as_str() {
                "/_rpc/claim" => {
                    let key: String = (0..24).map(|_| format!("{:02x}", rand::random::<u8>())).collect();
                    *app.rpc_key.lock().unwrap() = key.clone();
                    let methods = ["state","start","restartServer","resetConfig","readLog","isOnline","ls","fs","readText","writeText","cfgRead","cfgWrite","copy","pasteText","openLink","openApp","signIn","signInGuest","signInEmail","signOut","setFlag","notify","testSound","setVoiceChatActive","setImmersive","insets","immersiveOn","setTheme","minimize","http","extHttp","drop","sseStart","sseStop","wsOpen","wsSend","wsClose","preparePreview","pickFile","pickPath","ttsSelect","ttsStatus","ttsPrepare","ttsSpeak","ttsStop","ttsDelete","startVoiceInput","stopVoiceInput","cancelVoiceInput","localModel","checkUpdates","applyAppUpdate","applyCoreUpdate","cacheMediaImage","saveMediaImage","shareImage","share","install","resetInstall","grant"];
                    let out = json!({"key": key, "methods": methods.to_vec()}).to_string();
                    let _ = req.respond(tiny_http::Response::from_string(out).with_header(tiny_http::Header::from_bytes(&b"Content-Type"[..], &b"application/json"[..]).unwrap()));
                }
                "/_rpc/run" => {
                    let v: Value = serde_json::from_str(&body).unwrap_or(json!({}));
                    let key = v["key"].as_str().unwrap_or("").to_string();
                    let valid = { let k = app.rpc_key.lock().unwrap(); !k.is_empty() && *k == key };
                    let out = if !valid { "{}".to_string() } else {
                        let name = v["name"].as_str().unwrap_or("");
                        let args: Vec<Value> = v["args"].as_array().cloned().unwrap_or_default();
                        let res = rpc(&app, name, &args);
                        json!({"v": res}).to_string()
                    };
                    let _ = req.respond(tiny_http::Response::from_string(out).with_header(tiny_http::Header::from_bytes(&b"Content-Type"[..], &b"application/json"[..]).unwrap()));
                }
                "/_rpc/ld" => {
                    // каналы LiryDesktop (win:maximize, tts:started, voice:pcm…)
                    let v: Value = serde_json::from_str(&body).unwrap_or(json!({}));
                    let ch = v["channel"].as_str().unwrap_or("");
                    match ch {
                        "win:maximize" | "win:minimize" | "win:close" => win_ctl(&app, ch),
                        "tts:started" => {
                            // рендерер начал воспроизведение фразы
                            let gen = v["payload"]["gen"].as_u64().unwrap_or(0);
                            let id = v["payload"]["id"].as_u64().unwrap_or(0);
                            if app.tts.lock().unwrap().gen == gen { app.emit("tts_chunk", json!({"id": id})); }
                        }
                        "tts:done" => { app.emit("tts_level", json!({"level": 0.0})); app.emit("tts_state", json!({"state": "idle"})); }
                        "voice:pcm" => {}
                        _ => {}
                    }
                    let _ = req.respond(tiny_http::Response::from_string("{}"));
                }
                _ => { let _ = req.respond(tiny_http::Response::from_string("not found").with_status_code(404)); }
            }
            continue;
        }
        // GET
        if path == "/_events" {
            let (tx, rx): (Sender<String>, Receiver<String>) = mpsc::channel();
            app.subs.lock().unwrap().push(tx);
            let reader = ChanReader { rx, buf: b"retry: 1500\n\n".to_vec(), pos: 0 };
            let resp = tiny_http::Response::new(
                tiny_http::StatusCode(200),
                vec![tiny_http::Header::from_bytes(&b"Content-Type"[..], &b"text/event-stream"[..]).unwrap(),
                     tiny_http::Header::from_bytes(&b"Cache-Control"[..], &b"no-cache"[..]).unwrap()],
                reader, None, None);
            let _ = req.respond(resp);
            continue;
        }
        if path == "/_win/close" { win_ctl(&app, "win:close"); let _ = req.respond(tiny_http::Response::from_string("ok")); continue; }
        if path == "/_win/max" { win_ctl(&app, "win:maximize"); let _ = req.respond(tiny_http::Response::from_string("ok")); continue; }
        if path == "/_win/min" { win_ctl(&app, "win:minimize"); let _ = req.respond(tiny_http::Response::from_string("ok")); continue; }
        if let Some(resp) = serve_static(&app, &path, &url) {
            let _ = req.respond(resp);
        } else {
            let _ = req.respond(tiny_http::Response::from_string("not found").with_status_code(404));
        }
    }
}

fn win_ctl(app: &Arc<App>, ch: &str) {
    if let Some(w) = app.win.lock().unwrap().as_ref() {
        match ch {
            "win:maximize" => { if w.is_maximized().unwrap_or(false) { let _ = w.unmaximize(); } else { let _ = w.maximize(); } }
            "win:minimize" => { let _ = w.minimize(); }
            "win:close" => { let _ = w.close(); }
            _ => {}
        }
    }
}

fn serve_static(app: &Arc<App>, path: &str, url: &str) -> Option<tiny_http::Response<std::io::Cursor<Vec<u8>>>> {
    let uid = app.uid();
    let dec = url_decode(path);
    if dec.starts_with("/_resp/") {
        let id = dec.trim_start_matches("/_resp/").chars().filter(|c| c.is_ascii_alphanumeric() || *c == '.' || *c == '_' || *c == '-').collect::<String>();
        let f = app.cache_dir(&uid).join("resp").join(id);
        let data = fs::read(&f).ok()?;
        return Some(tiny_http::Response::from_data(data).with_header(tiny_http::Header::from_bytes(&b"Content-Type"[..], &b"application/octet-stream"[..]).unwrap()));
    }
    if dec.starts_with("/_preview/") {
        let rel = dec.trim_start_matches("/_preview/");
        let f = app.cache_dir(&uid).join("preview").join(rel);
        if !f.exists() { return None; }
        let mut data = fs::read(&f).ok()?;
        if rel.ends_with(".html") || rel.ends_with(".htm") {
            let mut html = String::from_utf8_lossy(&data).to_string();
            let shim = "<script>(function(){function m(){var d=Object.create(null);return{getItem:function(k){return k in d?d[k]:null},setItem:function(k,v){d[k]=String(v)},removeItem:function(k){delete d[k]},clear:function(){d=Object.create(null)},key:function(i){return Object.keys(d)[i]||null},get length(){return Object.keys(d).length}}};['localStorage','sessionStorage'].forEach(function(n){try{window[n].length}catch(e){try{Object.defineProperty(window,n,{value:m(),configurable:true})}catch(_){}}})})()</script>";
            if let Some(pos) = html.find('>').map(|p| html[..=p].rfind("<head").map(|_| p + 1)) { if pos.is_some() { html.insert_str(pos.unwrap(), shim); } }
            data = html.into_bytes();
        }
        return Some(tiny_http::Response::from_data(data).with_header(tiny_http::Header::from_bytes(&b"Content-Type"[..], mime_of(&f.to_string_lossy()).as_bytes()).unwrap()));
    }
    if let Some(q) = url.split_once('?').map(|(_, q)| q) {
        if dec == "/_media/" {
            let mut raw = String::new();
            for pair in q.split('&') { if let Some(v) = pair.strip_prefix("path=") { raw = url_decode(v); } }
            let f = app.resolve_any(&uid, &raw);
            let data = fs::read(&f).ok()?;
            return Some(tiny_http::Response::from_data(data).with_header(tiny_http::Header::from_bytes(&b"Content-Type"[..], mime_of(&f.to_string_lossy()).as_bytes()).unwrap()));
        }
    }
    let rel = if dec == "/" || dec == "/index.html" { "index.html".to_string() } else { dec.trim_start_matches('/').to_string() };
    let f = app.ui_dir.join(&rel);
    if !f.starts_with(&app.ui_dir) || !f.exists() { return None; }
    let data = fs::read(&f).ok()?;
    Some(tiny_http::Response::from_data(data).with_header(tiny_http::Header::from_bytes(&b"Content-Type"[..], mime_of(&rel).as_bytes()).unwrap()))
}
