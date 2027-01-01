mod layers;
use std::{sync::mpsc, thread::sleep, time::Duration};
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, Webview, WebviewUrl, webview::WebviewBuilder, window::WindowBuilder};

const PAGE: &str = include_str!("../page.html");

/// A stand-in dev server, so the page is a real cross-origin http page without Tauri's IPC.
fn serve() -> u16 {
    use std::io::{Read, Write};
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    std::thread::spawn(move || {
        for mut s in listener.incoming().flatten() {
            let mut buf = [0u8; 4096];
            let _ = s.read(&mut buf);
            let _ = write!(s, "HTTP/1.1 200 OK\r\ncontent-type: text/html\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{PAGE}", PAGE.len());
        }
    });
    port
}

#[tauri::command]
fn page_bounds(app: AppHandle, rect: layers::Rect) {
    if let Some(page) = app.get_webview("page") {
        let _ = page.set_bounds(tauri::Rect { position: LogicalPosition::new(rect.x, rect.y).into(), size: LogicalSize::new(rect.width, rect.height).into() });
    }
}

fn main() {
    layers::init();
    let port = serve();
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![layers::layers_set, page_bounds])
        .setup(move |app| {
            let window = WindowBuilder::new(app, "main").title("Layers spike").title_bar_style(tauri::TitleBarStyle::Overlay).hidden_title(true).inner_size(1000., 700.).position(80., 80.).focused(false).build()?;
            // Pages first (below), the interface last (on top).
            window.add_child(
                WebviewBuilder::new("page", WebviewUrl::External(format!("http://127.0.0.1:{port}/").parse().unwrap())).accept_first_mouse(true),
                LogicalPosition::new(220., 48.), LogicalSize::new(780., 652.))?;
            let ui = window.add_child(
                WebviewBuilder::new("ui", WebviewUrl::App("index.html".into())).transparent(true).auto_resize().accept_first_mouse(true),
                LogicalPosition::new(0., 0.), LogicalSize::new(1000., 700.))?;
            layers::install(&ui)?;
            if std::env::var("PROBE").is_ok() {
                let app = app.handle().clone();
                std::thread::spawn(move || { probe::run(&app); app.exit(0) });
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("the app to run");
}

fn on_main<T: Send + 'static>(app: &AppHandle, f: impl FnOnce() -> T + Send + 'static) -> T {
    let (tx, rx) = mpsc::channel();
    app.run_on_main_thread(move || { let _ = tx.send(f()); }).unwrap();
    rx.recv().unwrap()
}

fn eval(w: &Webview, js: &str) -> String {
    let (tx, rx) = mpsc::channel();
    w.eval_with_callback(js, move |r| { let _ = tx.send(r); }).unwrap();
    rx.recv_timeout(Duration::from_secs(3)).unwrap_or_else(|_| "<timeout>".into())
}

#[cfg(target_os = "macos")]
mod probe {
    use super::*;
    use objc2::{msg_send, runtime::AnyObject};
    use objc2_app_kit::{NSEvent, NSEventModifierFlags, NSEventType, NSView, NSWindow};
    use objc2_core_graphics::{CGEvent, CGEventField, CGScrollEventUnit};
    use objc2_foundation::{NSPoint, NSString};

    fn shot(n: u64, name: &str) {
        let path = format!("shots/{name}.png");
        let ok = std::process::Command::new("screencapture").args(["-x", "-o", "-l", &n.to_string(), &path]).status().map(|s| s.success());
        println!("  screenshot {path}: {ok:?}");
    }

    struct Ctx { win: usize, ui: usize, page: usize }

    unsafe fn nswin<'a>(c: &Ctx) -> &'a NSWindow { unsafe { &*(c.win as *const NSWindow) } }
    fn pt(c: &Ctx, x: f64, y: f64) -> NSPoint {
        let h = unsafe { nswin(c).contentView().unwrap().bounds().size.height };
        NSPoint::new(x, h - y)
    }
    /// Which of our webviews owns a view (walking up from a hit view).
    fn owner(c: &Ctx, mut v: *const AnyObject) -> String {
        if v.is_null() { return "nil".into() }
        let leaf = unsafe { (*v).class().name().to_str().unwrap().to_owned() };
        while !v.is_null() {
            if v as usize == c.ui { return format!("UI ({leaf})") }
            if v as usize == c.page { return format!("PAGE ({leaf})") }
            v = unsafe { msg_send![v, superview] };
        }
        format!("other ({leaf})")
    }
    fn responder(c: &Ctx) -> String {
        let r = unsafe { nswin(c).firstResponder() };
        r.map(|r| owner(c, &*r as *const _ as *const AnyObject)).unwrap_or("none".into())
    }
    fn hit(c: &Ctx, x: f64, y: f64) -> String {
        let v = unsafe { nswin(c).contentView().unwrap().hitTest(pt(c, x, y)) };
        owner(c, v.map(|v| &*v as *const NSView as *const AnyObject).unwrap_or(std::ptr::null()))
    }
    fn mouse(c: &Ctx, kind: NSEventType, x: f64, y: f64) {
        let w = unsafe { nswin(c) };
        let e = NSEvent::mouseEventWithType_location_modifierFlags_timestamp_windowNumber_context_eventNumber_clickCount_pressure(
            kind, pt(c, x, y), NSEventModifierFlags::empty(), 0., w.windowNumber(), None, 0, 1, 1.).unwrap();
        w.sendEvent(&e);
    }
    fn click(c: &Ctx, x: f64, y: f64) { mouse(c, NSEventType::LeftMouseDown, x, y); mouse(c, NSEventType::LeftMouseUp, x, y); }
    fn key(c: &Ctx, ch: &str, code: u16) {
        let w = unsafe { nswin(c) };
        for kind in [NSEventType::KeyDown, NSEventType::KeyUp] {
            let s = NSString::from_str(ch);
            let e = NSEvent::keyEventWithType_location_modifierFlags_timestamp_windowNumber_context_characters_charactersIgnoringModifiers_isARepeat_keyCode(
                kind, NSPoint::new(0., 0.), NSEventModifierFlags::empty(), 0., w.windowNumber(), None, &s, &s, false, code).unwrap();
            w.sendEvent(&e);
        }
    }
    fn scroll(c: &Ctx, x: f64, y: f64, dy: i32) -> String {
        let w = unsafe { nswin(c) };
        let p = pt(c, x, y);
        let screen = w.convertPointToScreen(p);
        let main_h = unsafe { objc2_app_kit::NSScreen::screens(objc2::MainThreadMarker::new_unchecked()).objectAtIndex(0).frame().size.height };
        let e = CGEvent::new_scroll_wheel_event2(None, CGScrollEventUnit::Pixel, 1, dy, 0, 0).unwrap();
        let _ = screen; CGEvent::set_location(Some(&e), objc2_core_foundation::CGPoint::new(p.x, main_h - p.y));
        CGEvent::set_integer_value_field(Some(&e), CGEventField::MouseEventWindowUnderMousePointer, w.windowNumber() as i64);
        CGEvent::set_integer_value_field(Some(&e), CGEventField::MouseEventWindowUnderMousePointerThatCanHandleThisEvent, w.windowNumber() as i64);
        let ns = NSEvent::eventWithCGEvent(&e).unwrap();
        let info = format!("event window={:?} locInWindow=({:.0},{:.0}) want=({:.0},{:.0})", ns.windowNumber(), ns.locationInWindow().x, ns.locationInWindow().y, p.x, p.y);
        w.sendEvent(&ns);
        info
    }

    pub fn run(app: &AppHandle) {
        sleep(Duration::from_secs(4));
        let _ = std::fs::create_dir_all("shots");
        let ui = app.get_webview("ui").unwrap();
        let page = app.get_webview("page").unwrap();
        let window = app.get_window("main").unwrap();
        let win = window.ns_window().unwrap() as usize;
        let (tx, rx) = mpsc::channel();
        let tx2 = tx.clone();
        ui.with_webview(move |w| { tx.send(w.inner() as usize).unwrap(); }).unwrap();
        page.with_webview(move |w| { tx2.send(w.inner() as usize).unwrap(); }).unwrap();
        let c = Ctx { win, ui: rx.recv().unwrap(), page: rx.recv().unwrap() };
        let n = on_main(app, move || unsafe { (*(win as *const NSWindow)).windowNumber() as u64 });
        println!("window number {n}; shape {:?}", layers::shape("ui"));
        let info = { let (ui, page) = (c.ui, c.page); on_main(app, move || unsafe {
            let w = &*(win as *const NSWindow);
            let cl = w.contentLayoutRect();
            let cv = w.contentView().unwrap().frame();
            let ins = |v: usize| -> String {
                let v = v as *mut AnyObject;
                let sel = objc2::sel!(obscuredContentInsets);
                let r: bool = msg_send![v, respondsToSelector: sel];
                if !r { return "n/a".into() }
                let e: objc2_foundation::NSEdgeInsets = msg_send![v, obscuredContentInsets];
                format!("t{} l{} b{} r{}", e.top, e.left, e.bottom, e.right)
            };
            let auto = |v: usize| -> String { let v = v as *mut AnyObject; let sel = objc2::sel!(_automaticallyAdjustsContentInsets); let r: bool = msg_send![v, respondsToSelector: sel]; if r { let b: bool = msg_send![v, _automaticallyAdjustsContentInsets]; b.to_string() } else { "n/a".into() } };
            format!("styleMask={:?} frame={:?} contentView={:?} contentLayoutRect={:?} ui insets {} auto {} ; page insets {} auto {}", w.styleMask(), w.frame().size, cv, cl, ins(ui), auto(ui), ins(page), auto(page))
        })};
        println!("  {info}");

        println!("== 1. overlay screenshot");
        shot(n, "1-overlay");

        // Everything touching AppKit runs on the main thread; ctx is plain numbers.
        let c = std::sync::Arc::new(c);
        macro_rules! main { ($c:ident => $($b:tt)*) => {{ let cc = c.clone(); on_main(app, move || { let $c = &*cc; $($b)* }) }} }

        println!("== 2. clicks (hitTest owner, first responder after)");
        for (name, x, y) in [("bar", 600., 40.), ("side", 100., 300.), ("page", 620., 450.), ("toast", 830., 640.), ("menu", 800., 100.), ("page again", 620., 450.)] {
            let r = main!(c => let h = hit(c, x, y); click(c, x, y); h);
            sleep(Duration::from_millis(300));
            println!("  {name:10} ({x},{y}) hit={r} responder={}", main!(c => responder(c)));
        }
        sleep(Duration::from_millis(300));
        println!("  ui log   {}", eval(&ui, "JSON.stringify(log)"));
        println!("  page log {}", eval(&page, "JSON.stringify(log)"));
        eval(&ui, "log.length=0"); eval(&page, "log.length=0");

        println!("== 3. scroll");
        println!("  page scrollY before {}", eval(&page, "scrollY"));
        for _ in 0..3 { println!("  over page: {}", main!(c => scroll(c, 620., 450., -60))); sleep(Duration::from_millis(50)); }
        sleep(Duration::from_millis(500));
        println!("  page scrollY after page-scroll {}", eval(&page, "scrollY"));
        for _ in 0..3 { main!(c => scroll(c, 830., 640., -60)); sleep(Duration::from_millis(50)); }
        sleep(Duration::from_millis(500));
        println!("  page scrollY after toast-scroll {}", eval(&page, "scrollY"));
        println!("  ui log   {}", eval(&ui, "JSON.stringify(log)"));
        println!("  page log {}", eval(&page, "JSON.stringify(log)"));
        eval(&page, "scrollTo(0,0)");
        eval(&ui, "log.length=0"); eval(&page, "log.length=0");
        sleep(Duration::from_millis(300));

        println!("== 4. keyboard");
        // page input at page (20..280, 20..40) -> window (240..500, 68..88)
        main!(c => click(c, 300., 78.));
        sleep(Duration::from_millis(300));
        println!("  after page-input click: responder={} page active={}", main!(c => responder(c)), eval(&page, "document.activeElement.id"));
        main!(c => key(c, "p", 35); key(c, "g", 5));
        sleep(Duration::from_millis(300));
        main!(c => click(c, 150., 24.)); // UI input in the bar (inside the 32pt titlebar strip)
        sleep(Duration::from_millis(300));
        println!("  after ui-input click: responder={} ui active={}", main!(c => responder(c)), eval(&ui, "document.activeElement.id"));
        main!(c => key(c, "u", 32); key(c, "i", 34));
        sleep(Duration::from_millis(300));
        main!(c => click(c, 300., 78.));
        sleep(Duration::from_millis(300));
        main!(c => key(c, "x", 7));
        sleep(Duration::from_millis(300));
        println!("  page input value={} ; ui input value={}", eval(&page, "document.getElementById('i').value"), eval(&ui, "document.getElementById('q').value"));
        println!("  ui log   {}", eval(&ui, "JSON.stringify(log)"));
        println!("  page log {}", eval(&page, "JSON.stringify(log)"));

        println!("== 5. hover / mousemove (key={} acceptsMoved={} appActive={})", main!(c => unsafe { nswin(c).isKeyWindow() }), main!(c => unsafe { nswin(c).acceptsMouseMovedEvents() }), main!(c => objc2_app_kit::NSApplication::sharedApplication(objc2::MainThreadMarker::new().unwrap()).isActive()));
        if std::env::var("KEYWIN").is_ok() { main!(c => unsafe { nswin(c).setAcceptsMouseMovedEvents(true); nswin(c).makeKeyWindow(); }); println!("  (acceptsMouseMovedEvents + makeKeyWindow; key={})", main!(c => unsafe { nswin(c).isKeyWindow() })); }
        eval(&page, "moves.length=0"); eval(&ui, "moves=0");
        // #hov at page (300..500, 200..300) -> window (520..720, 248..348)
        for i in 0..5 { main!(c => mouse(c, NSEventType::MouseMoved, 600. + i as f64, 300.)); sleep(Duration::from_millis(60)); }
        sleep(Duration::from_millis(300));
        println!("  in hole over #hov: page moves={} hovered={} ; ui moves={}", eval(&page, "JSON.stringify(moves.slice(-2))"), eval(&page, "!!document.querySelector('#hov:hover')"), eval(&ui, "moves"));
        shot(n, "5-hover");
        eval(&page, "moves.length=0"); eval(&ui, "moves=0");
        for i in 0..5 { main!(c => mouse(c, NSEventType::MouseMoved, 830. + i as f64, 640.)); sleep(Duration::from_millis(60)); }
        sleep(Duration::from_millis(300));
        println!("  over toast: page moves={} hovered={} ; ui moves={} last={}", eval(&page, "JSON.stringify(moves)"), eval(&page, "!!document.querySelector('#hov:hover')"), eval(&ui, "moves"), eval(&ui, "JSON.stringify(lastMove)"));
        println!("  toast :hover={}", eval(&ui, "!!document.querySelector('#toast:hover')"));
        let sim = |x: f64, y: f64| main!(c => unsafe {
            let w = nswin(c);
            let e = NSEvent::mouseEventWithType_location_modifierFlags_timestamp_windowNumber_context_eventNumber_clickCount_pressure(
                NSEventType::MouseMoved, pt(c, x, y), NSEventModifierFlags::empty(), 0., w.windowNumber(), None, 0, 0, 0.).unwrap();
            let _: () = msg_send![c.page as *mut AnyObject, _simulateMouseMove: &*e];
        });
        sim(600., 300.); sleep(Duration::from_millis(300));
        println!("  _simulateMouseMove into #hov: hovered={} moves={}", eval(&page, "!!document.querySelector('#hov:hover')"), eval(&page, "moves.length"));
        // Stale page hover under a cover: move the page's idea of the mouse outside it (WebKit testing SPI).
        main!(c => unsafe {
            let w = nswin(c);
            let e = NSEvent::mouseEventWithType_location_modifierFlags_timestamp_windowNumber_context_eventNumber_clickCount_pressure(
                NSEventType::MouseMoved, pt(c, 100., 300.), NSEventModifierFlags::empty(), 0., w.windowNumber(), None, 0, 0, 0.).unwrap();
            let sel = objc2::sel!(_simulateMouseMove:);
            let ok: bool = msg_send![c.page as *mut AnyObject, respondsToSelector: sel];
            if ok { let _: () = msg_send![c.page as *mut AnyObject, _simulateMouseMove: &*e]; } else { println!("  no _simulateMouseMove:"); }
        });
        sleep(Duration::from_millis(300));
        println!("  after page _simulateMouseMove to outside: page #hov hovered={}", eval(&page, "!!document.querySelector('#hov:hover')"));
        shot(n, "5-hover-toast");
        eval(&page, "moves.length=0"); eval(&ui, "moves=0");
        for i in 0..5 { main!(c => mouse(c, NSEventType::MouseMoved, 800. + i as f64, 100.)); sleep(Duration::from_millis(60)); }
        sleep(Duration::from_millis(300));
        println!("  over menu: page moves={} ; ui moves={}", eval(&page, "moves.length"), eval(&ui, "moves"));
        for i in 0..5 { main!(c => mouse(c, NSEventType::MouseMoved, 100. + i as f64, 300.)); sleep(Duration::from_millis(60)); }

        println!("== 6. snapshots");
        let snap = |name: &'static str| {
            let (tx, rx) = mpsc::channel();
            layers::snapshot(&page, move |r| { let _ = tx.send(r); });
            match rx.recv_timeout(Duration::from_secs(5)) {
                Ok(Ok(png)) => { std::fs::write(format!("shots/6-snap-{name}.png"), &png).unwrap(); println!("  {name}: ok {} bytes", png.len()) }
                Ok(Err(e)) => println!("  {name}: error {e}"),
                Err(_) => println!("  {name}: timeout"),
            }
        };
        eval(&page, "document.getElementById('hov').textContent='snapshot '+Date.now()");
        snap("visible");
        page.hide().unwrap(); sleep(Duration::from_millis(300));
        eval(&page, "document.getElementById('hov').textContent='changed while hidden'");
        sleep(Duration::from_millis(300));
        snap("hidden");
        shot(n, "8-hole-no-page");
        page.show().unwrap();
        page.set_position(LogicalPosition::new(5000., 5000.)).unwrap(); sleep(Duration::from_millis(300));
        eval(&page, "document.getElementById('hov').textContent='changed while off-screen'");
        sleep(Duration::from_millis(300));
        snap("offscreen");
        page.set_position(LogicalPosition::new(220., 48.)).unwrap();
        sleep(Duration::from_millis(300));

        println!("== 7. resize");
        window.set_size(LogicalSize::new(1300., 850.)).unwrap();
        sleep(Duration::from_millis(1000));
        let frames = main!(c => unsafe {
            let f = |p: usize| { let v = &*(p as *const NSView); let fr = v.frame(); format!("({:.0},{:.0} {:.0}x{:.0})", fr.origin.x, fr.origin.y, fr.size.width, fr.size.height) };
            format!("ui={} page={}", f(c.ui), f(c.page))
        });
        println!("  frames (AppKit, bottom-left origin) {frames}; shape {:?}", layers::shape("ui"));
        println!("  hits after resize: page(900,500)={} toast(1130,790)={}", main!(c => hit(c, 900., 500.)), main!(c => hit(c, 1130., 790.)));
        shot(n, "7-resized");
    }
}
#[cfg(not(target_os = "macos"))]
mod probe { pub fn run(_: &tauri::AppHandle) {} }
