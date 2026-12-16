//! The window: a tao window with the page in WebView2, served from the `fs`
//! custom protocol (no TCP port), off the window's thread:
//!   /part/<song id>/<n>   one finished part of a song, for the player
//!   /mash/<n>             the mashup preview just rendered
//!   /sample/<hash>        a warped chunk for the Remix
//!   POST /remix-out       the rendered remix, to be saved

use std::borrow::Cow;
use std::sync::{mpsc, Arc, Mutex};

use tao::dpi::LogicalSize;
use tao::event::{Event, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder};
use tao::platform::windows::{IconExtWindows, WindowExtWindows};
use tao::window::{Icon, WindowBuilder};
use wry::http::{Request, Response};
use wry::{WebContext, WebViewBuilder, WebViewBuilderExtWindows};

use crate::core::{Core, Notify, Paths, Shared};
use crate::native::{self, NativeHost};

const ORIGIN: &str = "http://fs.localhost/";

#[derive(Debug)]
enum Ev {
    Js(String),
    Zoom(f64),
    Title(String),
}

const CSP: &str = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; media-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";

fn empty(status: u16) -> Response<Cow<'static, [u8]>> {
    Response::builder().status(status).body(Cow::Borrowed(&b""[..])).unwrap()
}

/// %xx and + in a query value.
fn pct(v: &str) -> String {
    let b = v.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        match b[i] {
            b'%' if i + 2 < b.len() && v.is_char_boundary(i + 1) && v.is_char_boundary(i + 3) => match u8::from_str_radix(&v[i + 1..i + 3], 16) {
                Ok(x) => { out.push(x); i += 3; }
                Err(_) => { out.push(b'%'); i += 1; }
            },
            b'+' => { out.push(b' '); i += 1; }
            c => { out.push(c); i += 1; }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn serve(sh: &Shared, req: Request<Vec<u8>>) -> Response<Cow<'static, [u8]>> {
    let path = req.uri().path().trim_start_matches('/').to_string();
    if req.method() == "POST" {
        // The remix the page rendered, as a WAV: remix-out?name=...&bpm=...&key=...
        if path == "remix-out" {
            let q = req.uri().query().unwrap_or("");
            let get = |k: &str| q.split('&').find_map(|kv| kv.strip_prefix(&format!("{k}="))).map(pct).unwrap_or_default();
            let r = sh.save_remix(&get("name"), get("bpm").parse::<f64>().ok(), &get("key"), req.body(), get("kind") == "mashup");
            let (status, body) = match r {
                Ok(v) => (200, v.to_string()),
                Err(e) => (500, serde_json::Value::String(e).to_string()),
            };
            return Response::builder().status(status).header("Content-Type", "application/json").body(Cow::Owned(body.into_bytes())).unwrap();
        }
        // A take recorded in the mixer, as a WAV: record-out?id=<song id>
        if path == "record-out" {
            let q = req.uri().query().unwrap_or("");
            let id = q.split('&').find_map(|kv| kv.strip_prefix("id=")).map(pct).unwrap_or_default();
            let kind = q.split('&').find_map(|kv| kv.strip_prefix("label=")).map(pct).unwrap_or_default();
            let num = |k: &str| q.split('&').find_map(|kv| kv.strip_prefix(&format!("{k}="))).and_then(|v| v.parse::<f64>().ok()).unwrap_or(0.0);
            let finish = crate::audio::Finish { hiss: num("hiss").clamp(0.0, 2.0) as u8, louder: num("louder").clamp(0.0, 12.0) };
            let (status, body) = match sh.save_recording(&id, &kind, finish, req.body()) {
                Ok(v) => (200, v.to_string()),
                Err(e) => (500, serde_json::Value::String(e).to_string()),
            };
            return Response::builder().status(status).header("Content-Type", "application/json").body(Cow::Owned(body.into_bytes())).unwrap();
        }
        return empty(404);
    }
    if req.method() != "GET" {
        return empty(405);
    }
    if let Some(hash) = path.strip_prefix("sample/") {
        return match sh.remix_sample(hash).and_then(|p| std::fs::read(p).ok()) {
            Some(b) => Response::builder().header("Content-Type", "audio/wav").header("Cache-Control", "no-store").body(Cow::Owned(b)).unwrap(),
            None => empty(404),
        };
    }
    if let Some(rest) = path.strip_prefix("part/") {
        let mut it = rest.split('/');
        let (id, n) = (it.next().unwrap_or(""), it.next().and_then(|n| n.parse::<usize>().ok()));
        let Some(p) = n.and_then(|n| sh.file_of(id, n)) else { return empty(404) };
        let ct = match p.extension().map(|e| e.to_string_lossy().to_ascii_lowercase()).as_deref() {
            Some("mp3") => "audio/mpeg",
            Some("flac") => "audio/flac",
            _ => "audio/wav",
        };
        return match std::fs::read(&p) {
            Ok(b) => Response::builder().header("Content-Type", ct).header("Cache-Control", "no-store").body(Cow::Owned(b)).unwrap(),
            Err(_) => empty(404),
        };
    }
    if let Some(n) = path.strip_prefix("mash/").and_then(|n| n.parse::<u64>().ok()) {
        return match std::fs::read(sh.preview_path(n)) {
            Ok(b) => Response::builder().header("Content-Type", "audio/wav").header("Cache-Control", "no-store").body(Cow::Owned(b)).unwrap(),
            Err(_) => empty(404),
        };
    }
    let path = if path.is_empty() { "index.html".to_string() } else { path };
    match crate::web_file(&path) {
        Some((b, ct)) => Response::builder()
            .header("Content-Type", ct)
            .header("Content-Security-Policy", CSP)
            .header("X-Content-Type-Options", "nosniff")
            .header("Cache-Control", "no-store")
            .body(Cow::Borrowed(b))
            .unwrap(),
        None => empty(404),
    }
}

fn data_dir() -> std::path::PathBuf {
    #[cfg(feature = "test-hooks")]
    if let Some(p) = std::env::var_os("FSTEMS_TEST_DATA") {
        return p.into();
    }
    std::env::var_os("LOCALAPPDATA").map(std::path::PathBuf::from).unwrap_or_else(std::env::temp_dir).join("FusionStems")
}

fn exe_dir() -> std::path::PathBuf {
    std::env::current_exe().ok().and_then(|p| p.parent().map(|d| d.to_path_buf())).unwrap_or_else(|| ".".into())
}

pub fn run() -> Result<(), String> {
    for (k, _) in std::env::vars_os() {
        if k.to_string_lossy().to_ascii_uppercase().starts_with("WEBVIEW2_") {
            std::env::remove_var(&k);
        }
    }
    if !native::single_instance() {
        return Ok(());
    }
    let dir = data_dir();
    let _ = std::fs::create_dir_all(&dir);

    let event_loop = EventLoopBuilder::<Ev>::with_user_event().build();
    let proxy = event_loop.create_proxy();
    let icon = Icon::from_resource(1, None).ok();
    let window = WindowBuilder::new()
        .with_title("FusionStems")
        .with_resizable(true)
        .with_inner_size(LogicalSize::new(1280.0, 820.0))
        .with_min_inner_size(LogicalSize::new(900.0, 600.0))
        .with_window_icon(icon)
        .with_visible(false)
        .build(&event_loop)
        .map_err(|e| e.to_string())?;
    let hwnd = window.hwnd() as isize;
    let (ground, saved_dark, zoom) = crate::look::startup(&dir, "fusionstems");
    let dark = saved_dark.unwrap_or(true);
    native::style_window(hwnd, dark);
    let bg = ground.map(|(r, g, b)| (r, g, b, 255)).unwrap_or((16, 18, 22, 255));

    let np = Mutex::new(proxy.clone());
    let notify: Notify = Arc::new(move |v: serde_json::Value| {
        // Progress goes in the title bar, so it shows on the taskbar too.
        if v["type"] == "title" {
            let _ = np.lock().unwrap_or_else(|e| e.into_inner()).send_event(Ev::Title(v["text"].as_str().unwrap_or("FusionStems").to_string()));
            return;
        }
        let _ = np.lock().unwrap_or_else(|e| e.into_inner()).send_event(Ev::Js(format!("window.fsEvent({v})")));
    });
    let exe = exe_dir();
    let paths = Paths { tools: exe.join("tools"), runtime: exe.join("onnxruntime.dll"), models: exe.join("engine"), data: dir.clone() };
    let core = Core::new(Box::new(NativeHost { hwnd }), paths, notify);
    let shared = core.shared.clone();
    let quit = core.shared.clone();

    let (tx, rx) = mpsc::channel::<(u64, String, serde_json::Value)>();
    let wp = Mutex::new(proxy.clone());
    std::thread::spawn(move || {
        let mut core = core;
        let wp = std::sync::Arc::new(wp);
        fn reply<T: 'static>(wp: &Mutex<tao::event_loop::EventLoopProxy<T>>, id: u64, r: std::thread::Result<Result<serde_json::Value, String>>, wrap: fn(String) -> T) {
            if id == 0 {
                return;
            }
            let js = match r {
                Ok(Ok(v)) => format!("window.fsReply({id},true,{v})"),
                Ok(Err(e)) => format!("window.fsReply({id},false,{})", serde_json::Value::String(e)),
                Err(_) => format!("window.fsReply({id},false,\"Something went wrong. Try again.\")"),
            };
            let _ = wp.lock().unwrap_or_else(|e| e.into_inner()).send_event(wrap(js));
        }
        for (id, cmd, args) in rx {
            // Fitting a part to a tempo takes seconds: it gets its own thread
            // so the rest of the app keeps answering.
            if cmd == "mash_warp" {
                let (sh, wp) = (core.shared.clone(), wp.clone());
                std::thread::spawn(move || {
                    let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| sh.mash_warp(&args)));
                    reply(&wp, id, r, Ev::Js);
                });
                continue;
            }
            let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| core.handle(&cmd, &args)));
            reply(&wp, id, r, Ev::Js);
        }
    });

    let mut ctx = WebContext::new(Some(dir.join("WebView2")));
    let drop_tx = Mutex::new(tx.clone());
    let ipc_tx = Mutex::new(tx);
    let zoom_proxy = Mutex::new(proxy.clone());
    #[allow(unused_mut)]
    let mut args = String::from("--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,AutofillServerCommunication --autoplay-policy=no-user-gesture-required");
    #[cfg(feature = "test-hooks")]
    if let Some(p) = std::env::var("FSTEMS_DEBUG_PORT").ok().and_then(|p| p.parse::<u16>().ok()) {
        args.push_str(&format!(" --remote-debugging-port={p} --remote-debugging-address=127.0.0.1"));
    }
    let webview = WebViewBuilder::new(&window)
        .with_additional_browser_args(args)
        .with_web_context(&mut ctx)
        .with_incognito(true)
        .with_asynchronous_custom_protocol("fs".into(), move |req, responder| {
            let sh = shared.clone();
            // A fault while answering must still answer, or the page would wait for ever.
            std::thread::spawn(move || responder.respond(std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| serve(&sh, req))).unwrap_or_else(|_| empty(500))));
        })
        .with_initialization_script(&crate::look::init_script(&dir, "fusionstems"))
        .with_url(format!("{ORIGIN}index.html"))
        .with_browser_accelerator_keys(false)
        .with_devtools(false)
        .with_hotkeys_zoom(false)
        .with_background_color(bg)
        .with_ipc_handler(move |req: Request<String>| {
            if !req.uri().to_string().starts_with(ORIGIN) {
                return;
            }
            let Ok(v) = serde_json::from_str::<serde_json::Value>(req.body()) else { return };
            let id = v.get("id").and_then(|x| x.as_u64()).unwrap_or(0);
            let cmd = v.get("cmd").and_then(|x| x.as_str()).unwrap_or("").to_string();
            let args = v.get("args").cloned().unwrap_or(serde_json::json!({}));
            #[cfg(feature = "test-hooks")]
            let test_paths = std::env::var_os("FSTEMS_TEST_PICK").is_some();
            #[cfg(not(feature = "test-hooks"))]
            let test_paths = false;
            if cmd.is_empty() || (cmd == "import_paths" && !test_paths) {
                // Dropped files only arrive through the drop handler below.
                return;
            }
            if cmd == "look_window" {
                if let Some(z) = args.get("zoom").and_then(|z| z.as_f64()).filter(|z| (0.5..=2.0).contains(z)) {
                    let _ = zoom_proxy.lock().unwrap_or_else(|e| e.into_inner()).send_event(Ev::Zoom(z));
                }
            }
            let _ = ipc_tx.lock().unwrap_or_else(|e| e.into_inner()).send((id, cmd, args));
        })
        .with_navigation_handler(|u: String| u.starts_with(ORIGIN))
        .with_new_window_req_handler(|_| false)
        .with_download_started_handler(|_, _| false)
        .build()
        .map_err(|e| format!("Couldn't start the Microsoft Edge WebView2 runtime. Install it from Microsoft and try again.\n\n{e}"))?;
    listen_for_dropped_files(&webview, drop_tx, Mutex::new(proxy.clone()));
    reload_if_the_page_dies(&webview);
    if zoom != 1.0 {
        let _ = webview.zoom(zoom);
    }
    window.set_visible(true);

    event_loop.run(move |event, _, flow| {
        *flow = ControlFlow::Wait;
        match event {
            Event::WindowEvent { event: WindowEvent::CloseRequested, .. } => {
                // The song being worked on is dropped; finished ones are saved already.
                window.set_visible(false);
                quit.shutdown();
                std::process::exit(0);
            }
            Event::UserEvent(Ev::Title(t)) => window.set_title(&t),
            Event::UserEvent(Ev::Zoom(z)) => {
                let _ = webview.zoom(z);
            }
            Event::UserEvent(Ev::Js(js)) => {
                let _ = webview.evaluate_script(&js);
            }
            _ => {}
        }
    });
}

/// Files dragged in from File Explorer. The page can't see where a dropped
/// file lives on disk, so it hands the dropped File objects to WebView2
/// (`chrome.webview.postMessageWithAdditionalObjects`), which gives us their
/// real paths. The page's own drag and drop (none yet) is
/// untouched, because the window's drop target stays WebView2's.
/// The page runs in a process of its own. If that process dies (out of memory, a browser fault) the window
/// would stay blank for good, so the page is loaded again. The songs and their files live on this side and are untouched.
fn reload_if_the_page_dies(webview: &wry::WebView) {
    use webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED;
    use webview2_com::ProcessFailedEventHandler;
    use wry::WebViewExtWindows;
    let Ok(core) = (unsafe { webview.controller().CoreWebView2() }) else { return };
    let handler = ProcessFailedEventHandler::create(Box::new(move |sender, args| {
        let (Some(sender), Some(args)) = (sender, args) else { return Ok(()) };
        let mut kind = Default::default();
        unsafe { args.ProcessFailedKind(&mut kind)? };
        if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED {
            crate::core::RECOVERED.store(true, std::sync::atomic::Ordering::SeqCst);
            let _ = unsafe { sender.Reload() };
        }
        Ok(())
    }));
    let mut token = Default::default();
    let _ = unsafe { core.add_ProcessFailed(&handler, &mut token) };
}

fn listen_for_dropped_files(webview: &wry::WebView, tx: Mutex<mpsc::Sender<(u64, String, serde_json::Value)>>, proxy: Mutex<tao::event_loop::EventLoopProxy<Ev>>) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{ICoreWebView2File, ICoreWebView2WebMessageReceivedEventArgs2};
    use webview2_com::{take_pwstr, WebMessageReceivedEventHandler};
    use windows::core::{Interface, PWSTR};
    use wry::WebViewExtWindows;
    let Ok(core) = (unsafe { webview.controller().CoreWebView2() }) else { return };
    let mut seen = std::collections::HashSet::<u64>::new();
    let handler = WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
        let Some(args) = args else { return Ok(()) };
        #[cfg(feature = "test-hooks")]
        if let Ok(d) = std::env::var("FSTEMS_TEST_LOG") {
            use std::io::Write;
            let mut b = PWSTR::null();
            let body = if unsafe { args.TryGetWebMessageAsString(&mut b) }.is_ok() { take_pwstr(b) } else { "?".into() };
            if body.contains("fsDrop") {
                if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(std::path::Path::new(&d).join("drops.log")) {
                    let _ = writeln!(f, "msg {body}");
                }
            }
        }
        let mut src = PWSTR::null();
        unsafe { args.Source(&mut src)? };
        if !take_pwstr(src).starts_with(ORIGIN) {
            return Ok(());
        }
        let mut body = PWSTR::null();
        if unsafe { args.TryGetWebMessageAsString(&mut body) }.is_err() {
            return Ok(());
        }
        let Ok(v) = serde_json::from_str::<serde_json::Value>(&take_pwstr(body)) else { return Ok(()) };
        let Some(id) = v.get("fsDrop").and_then(|x| x.as_u64()) else { return Ok(()) };
        // Tell the page it arrived, so it stops sending it again.
        let _ = proxy.lock().unwrap_or_else(|e| e.into_inner()).send_event(Ev::Js(format!("window.fsDropAck && window.fsDropAck({id})")));
        if !seen.insert(id) {
            return Ok(()); // sent again while the first one was on its way
        }
        let mut paths: Vec<String> = Vec::new();
        if let Ok(a2) = args.cast::<ICoreWebView2WebMessageReceivedEventArgs2>() {
            if let Ok(objs) = unsafe { a2.AdditionalObjects() } {
                let mut n = 0u32;
                let _ = unsafe { objs.Count(&mut n) };
                for i in 0..n.min(10000) {
                    let Ok(o) = (unsafe { objs.GetValueAtIndex(i) }) else { continue };
                    let Ok(f) = o.cast::<ICoreWebView2File>() else { continue };
                    let mut p = PWSTR::null();
                    if unsafe { f.Path(&mut p) }.is_ok() {
                        let p = take_pwstr(p);
                        if !p.is_empty() {
                            paths.push(p);
                        }
                    }
                }
            }
        }
        #[cfg(feature = "test-hooks")]
        if let Ok(d) = std::env::var("FSTEMS_TEST_LOG") {
            use std::io::Write;
            if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(std::path::Path::new(&d).join("drops.log")) {
                let _ = writeln!(f, "drop {id} {paths:?}");
            }
        }
        let _ = tx.lock().unwrap_or_else(|e| e.into_inner()).send((id, "import_paths".into(), serde_json::json!({"paths": paths})));
        Ok(())
    }));
    let mut token = Default::default();
    let _ = unsafe { core.add_WebMessageReceived(&handler, &mut token) };
}
