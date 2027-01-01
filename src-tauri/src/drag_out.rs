//! Files dragged out of the interface (detached.rs's native drag): a Files
//! row, or a file's tab, whose drag left the window is handed to macOS, which
//! draws it with the file's icon and lets it go in Finder or any app, as a
//! copy. The interface's own drag (drag.ts) stops there.
use std::path::PathBuf;
use tauri::Webview;

/// Told to the interface when a `tear` drag ends: `{ webview, taken, at }`,
/// `at` the screen point it was let go at (logical, from the top left).
#[cfg(target_os = "macos")]
const ENDED: &str = "drag_out_ended";

/// Hand `paths` to macOS as a drag, from the press the interface is dragging
/// with. False when that can't be done (no drag under way, not macOS): the
/// interface asks again on the pointer's next move. With `tear` (a file's
/// tab), a drag nothing takes doesn't fly back, and the interface hears where
/// it ended, to open the tab in a window there.
#[tauri::command]
pub async fn drag_out(webview: Webview, paths: Vec<PathBuf>, tear: Option<bool>) -> bool {
    #[cfg(target_os = "macos")]
    {
        let tear = tear.unwrap_or(false);
        let (tx, rx) = tokio::sync::oneshot::channel();
        let from = webview.clone();
        // `with_webview` runs on the main thread, where AppKit's drags begin.
        let sent = webview.with_webview(move |w| {
            let began = unsafe { mac::begin(w.inner() as *mut objc2::runtime::AnyObject, &paths, tear) };
            *mac::TORN.lock().unwrap_or_else(|e| e.into_inner()) = (began && tear).then_some(from);
            let _ = tx.send(began);
        });
        if sent.is_err() {
            return false;
        }
        rx.await.unwrap_or(false)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (webview, paths, tear);
        false
    }
}

#[cfg(target_os = "macos")]
mod mac {
    use objc2::rc::{Allocated, Retained};
    use objc2::runtime::{AnyClass, AnyObject, Bool, ClassBuilder, Sel};
    use objc2::{msg_send, sel};
    use objc2_foundation::{NSPoint, NSRect, NSSize, NSString};
    use std::path::PathBuf;
    use std::sync::Mutex;
    use tauri::{Emitter, Webview};

    /// The interface whose tab is being dragged, waiting to hear where it ends.
    pub static TORN: Mutex<Option<Webview>> = Mutex::new(None);

    /// `NSEventTypeLeftMouseDragged` and `NSEventTypeLeftMouseUp`.
    const LEFT_MOUSE_DRAGGED: usize = 6;
    const LEFT_MOUSE_UP: usize = 2;
    /// `NSDragOperationCopy`: let go anywhere, it's copied, never moved out of the project.
    const COPY: usize = 1;
    const ICON: f64 = 32.;

    unsafe extern "C-unwind" fn operations(_: &AnyObject, _: Sel, _session: *mut AnyObject, _context: isize) -> usize {
        COPY
    }

    /// macOS's drag ended at `at` (the screen's points, from the bottom left),
    /// taken by Finder, an app or a window of Chat's when `operation` isn't none.
    unsafe extern "C-unwind" fn ended(_: &AnyObject, _: Sel, _session: *mut AnyObject, at: NSPoint, operation: usize) {
        let Some(webview) = TORN.lock().unwrap_or_else(|e| e.into_inner()).take() else { return };
        // Windows are placed from the top left of the first screen.
        let top = unsafe {
            let screens: *mut AnyObject = msg_send![AnyClass::get(c"NSScreen").expect("NSScreen"), screens];
            let first: *mut AnyObject = msg_send![screens, firstObject];
            if first.is_null() {
                return;
            }
            let frame: NSRect = msg_send![first, frame];
            frame.size.height
        };
        let _ = webview.emit(super::ENDED, serde_json::json!({ "webview": webview.label(), "taken": operation != 0, "at": [at.x, top - at.y] }));
    }

    /// The object that tells macOS what may be done with Chat's drags.
    fn source() -> *mut AnyObject {
        static SOURCE: std::sync::OnceLock<usize> = std::sync::OnceLock::new();
        *SOURCE.get_or_init(|| unsafe {
            let superclass = AnyClass::get(c"NSObject").expect("NSObject");
            let class = match AnyClass::get(c"ChatDragSource") {
                Some(class) => class,
                None => {
                    let mut builder = ClassBuilder::new(c"ChatDragSource", superclass).expect("a new class");
                    builder.add_method(sel!(draggingSession:sourceOperationMaskForDraggingContext:), operations as unsafe extern "C-unwind" fn(_, _, _, _) -> _);
                    builder.add_method(sel!(draggingSession:endedAtPoint:operation:), ended as unsafe extern "C-unwind" fn(_, _, _, _, _));
                    builder.register()
                }
            };
            let object: Retained<AnyObject> = msg_send![class, new];
            // Kept for the app's life.
            Retained::into_raw(object) as usize
        }) as *mut AnyObject
    }

    /// Begin macOS's drag of `paths` from `view` (the interface's WKWebView),
    /// with the mouse-dragged event AppKit is handling now.
    /// With `tear`, one nothing takes stays where it's let go.
    pub unsafe fn begin(view: *mut AnyObject, paths: &[PathBuf], tear: bool) -> bool {
        unsafe {
            let Some(app_class) = AnyClass::get(c"NSApplication") else { return false };
            let app: *mut AnyObject = msg_send![app_class, sharedApplication];
            let event: *mut AnyObject = msg_send![app, currentEvent];
            if event.is_null() || view.is_null() {
                return false;
            }
            let kind: usize = msg_send![event, type];
            if kind != LEFT_MOUSE_DRAGGED {
                return false;
            }
            let at: NSPoint = msg_send![event, locationInWindow];
            let items: Retained<AnyObject> = msg_send![AnyClass::get(c"NSMutableArray").expect("NSMutableArray"), new];
            let workspace: *mut AnyObject = msg_send![AnyClass::get(c"NSWorkspace").expect("NSWorkspace"), sharedWorkspace];
            let in_view: NSPoint = msg_send![view, convertPoint: at, fromView: std::ptr::null_mut::<AnyObject>()];
            for (n, path) in paths.iter().enumerate() {
                let Some(path) = path.to_str() else { continue };
                let string = NSString::from_str(path);
                let url: *mut AnyObject = msg_send![AnyClass::get(c"NSURL").expect("NSURL"), fileURLWithPath: &*string];
                if url.is_null() {
                    continue;
                }
                let item: Allocated<AnyObject> = msg_send![AnyClass::get(c"NSDraggingItem").expect("NSDraggingItem"), alloc];
                let item: Retained<AnyObject> = msg_send![item, initWithPasteboardWriter: url];
                // The file's own icon, as Finder drags it.
                let icon: *mut AnyObject = msg_send![workspace, iconForFile: &*string];
                let _: () = msg_send![icon, setSize: NSSize { width: ICON, height: ICON }];
                let step = n as f64 * 4.;
                // WKWebView is flipped: y grows downward.
                let frame = NSRect { origin: NSPoint { x: in_view.x - ICON / 2. + step, y: in_view.y - ICON / 2. + step }, size: NSSize { width: ICON, height: ICON } };
                let _: () = msg_send![&*item, setDraggingFrame: frame, contents: icon];
                let _: () = msg_send![&*items, addObject: &*item];
            }
            let count: usize = msg_send![&*items, count];
            if count == 0 {
                return false;
            }
            // WebKit never sees the button come up once macOS has the
            // pointer: told now, so the page doesn't stay pressed.
            let when: f64 = msg_send![event, timestamp];
            let number: isize = msg_send![event, windowNumber];
            let up: *mut AnyObject = msg_send![AnyClass::get(c"NSEvent").expect("NSEvent"),
                mouseEventWithType: LEFT_MOUSE_UP,
                location: at,
                modifierFlags: 0usize,
                timestamp: when,
                windowNumber: number,
                context: std::ptr::null_mut::<AnyObject>(),
                eventNumber: 0isize,
                clickCount: 1isize,
                pressure: 0f32];
            if !up.is_null() {
                let _: () = msg_send![view, mouseUp: up];
            }
            let session: *mut AnyObject = msg_send![view, beginDraggingSessionWithItems: &*items, event: event, source: source()];
            if session.is_null() {
                return false;
            }
            let _: () = msg_send![session, setAnimatesToStartingPositionsOnCancelOrFail: Bool::new(!tear)];
            true
        }
    }
}
