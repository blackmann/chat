//! Each window is a stack of webviews: pages (the browser tab's) under the
//! interface, which is transparent where a page shows. The interface says
//! where those "holes" are and what of its own is drawn over them ("covers":
//! toasts, menus, tooltips, dialogs). A point in a hole and not under a cover
//! belongs to the page below; every other point is the interface's.
//!
//! Use (proven in spikes/layers):
//!   0. [`init`] before any webview exists.
//!   1. Page webviews first, then the interface last (topmost),
//!      `.transparent(true).auto_resize()`, and [`install`] on it.
//!   2. [`layers_set`] in `invoke_handler`.
//!   3. The interface calls `invoke('layers_set', { holes, covers })` with
//!      rects in CSS px from its top-left, whenever they change (src/app/layers.ts).
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use tauri::{Runtime, Webview};

#[derive(Clone, Copy, Debug, Default, serde::Deserialize, serde::Serialize)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}
impl Rect {
    fn has(&self, x: f64, y: f64) -> bool {
        x >= self.x && y >= self.y && x < self.x + self.width && y < self.y + self.height
    }
}

#[derive(Default, Debug, Clone)]
pub struct Shape {
    pub holes: Vec<Rect>,
    pub covers: Vec<Rect>,
}
impl Shape {
    pub fn through(&self, x: f64, y: f64) -> bool {
        self.holes.iter().any(|r| r.has(x, y)) && !self.covers.iter().any(|r| r.has(x, y))
    }
}

/// Shapes by interface webview label, and the label of each installed NSView.
static SHAPES: LazyLock<Mutex<HashMap<String, Shape>>> = LazyLock::new(Default::default);
static VIEWS: LazyLock<Mutex<HashMap<usize, String>>> = LazyLock::new(Default::default);

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn through_view(view: usize, x: f64, y: f64) -> bool {
    let Some(label) = VIEWS.lock().unwrap_or_else(|e| e.into_inner()).get(&view).cloned() else { return false };
    SHAPES.lock().unwrap_or_else(|e| e.into_inner()).get(&label).is_some_and(|s| s.through(x, y))
}

/// The holes and covers an interface webview last reported.
pub fn shape(label: &str) -> Shape {
    SHAPES.lock().unwrap_or_else(|e| e.into_inner()).get(label).cloned().unwrap_or_default()
}

/// The interface reports where pages show through it and what of its own covers them.
#[tauri::command]
pub fn layers_set<R: Runtime>(webview: Webview<R>, holes: Vec<Rect>, covers: Vec<Rect>) {
    SHAPES.lock().unwrap_or_else(|e| e.into_inner()).insert(webview.label().to_owned(), Shape { holes, covers });
}

/// Call first thing, before any webview exists: see [`mac::init`].
pub fn init() {
    #[cfg(target_os = "macos")]
    mac::init();
}

/// Lets the interface webview's holes through to what is below it, and pins
/// its content to the view's top-left.
pub fn install<R: Runtime>(ui: &Webview<R>) -> tauri::Result<()> {
    let label = ui.label().to_owned();
    ui.with_webview(move |_w| {
        #[cfg(target_os = "macos")]
        unsafe {
            let view = _w.inner() as usize;
            mac::init();
            mac::zero_insets(view as *mut _);
            VIEWS.lock().unwrap_or_else(|e| e.into_inner()).insert(view, label);
        }
        #[cfg(not(target_os = "macos"))]
        let _ = label;
    })
}

/// An installed interface webview's native view (macOS: its WKWebView), by label: pages go under it.
pub fn ui_view(label: &str) -> Option<usize> {
    VIEWS.lock().unwrap_or_else(|e| e.into_inner()).iter().find(|(_, l)| l.as_str() == label).map(|(v, _)| *v)
}

/// The interface webview is gone: forget its shape.
pub fn forget(label: &str) {
    SHAPES.lock().unwrap_or_else(|e| e.into_inner()).remove(label);
    VIEWS.lock().unwrap_or_else(|e| e.into_inner()).retain(|_, l| l != label);
}

/// A PNG of a page webview's contents (WKWebView takeSnapshot). Calls back on the main thread.
pub fn snapshot<R: Runtime>(page: &Webview<R>, done: impl FnOnce(Result<Vec<u8>, String>) + Send + 'static) {
    let done = Mutex::new(Some(done));
    let r = page.with_webview(move |_w| {
        #[cfg(target_os = "macos")]
        unsafe {
            mac::snapshot(_w.inner().cast(), Box::new(move |r| if let Some(d) = done.lock().unwrap_or_else(|e| e.into_inner()).take() { d(r) }))
        }
        #[cfg(not(target_os = "macos"))]
        if let Some(d) = done.lock().unwrap_or_else(|e| e.into_inner()).take() {
            d(Err("snapshots are macOS-only for now".into()))
        }
    });
    if let Err(e) = r {
        eprintln!("snapshot: {e}")
    }
}

#[cfg(target_os = "macos")]
pub mod mac {
    use block2::RcBlock;
    use objc2::{ffi, msg_send, runtime::{AnyClass, AnyObject, Sel}, sel};
    use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep, NSImage};
    use objc2_foundation::{NSDictionary, NSError, NSPoint, NSRect};
    use objc2_web_kit::{WKSnapshotConfiguration, WKWebView};

    unsafe fn local(this: *mut AnyObject, point_in_superview: NSPoint) -> (f64, f64) {
        unsafe {
            let superview: *mut AnyObject = msg_send![this, superview];
            let local: NSPoint = msg_send![this, convertPoint: point_in_superview, fromView: superview];
            let bounds: NSRect = msg_send![this, bounds];
            let flipped: bool = msg_send![this, isFlipped];
            (local.x, if flipped { local.y } else { bounds.size.height - local.y })
        }
    }

    type HitTest = unsafe extern "C-unwind" fn(*mut AnyObject, Sel, NSPoint) -> *mut AnyObject;
    static ORIGINAL: std::sync::OnceLock<HitTest> = std::sync::OnceLock::new();

    unsafe extern "C-unwind" fn hit_test(this: *mut AnyObject, sel: Sel, point: NSPoint) -> *mut AnyObject {
        unsafe {
            let (x, y) = local(this, point);
            if super::through_view(this as usize, x, y) {
                return std::ptr::null_mut();
            }
            (ORIGINAL.get().unwrap())(this, sel, point)
        }
    }

    /// Replaces `-[WKWebView hitTest:]` process-wide with one that returns nil in the
    /// holes of installed views (so AppKit picks the sibling view below) and calls
    /// the original otherwise. Must run before any WKWebView is hit-tested: AppKit's
    /// `_NSViewHitTest` caches each class's `hitTest:` IMP, so methods added later
    /// (or to WebKit's KVO subclass) are never called by event dispatch.
    /// (isa-swizzling the one view to a runtime subclass instead breaks WebKit's KVO
    /// subclass and crashes in -addSubview: on macOS 27.)
    pub fn init() {
        static ONCE: std::sync::Once = std::sync::Once::new();
        ONCE.call_once(|| unsafe {
            let class = AnyClass::get(c"WKWebView").expect("WebKit");
            let method = ffi::class_getInstanceMethod(class, sel!(hitTest:));
            assert!(!method.is_null());
            let ours: objc2::runtime::Imp = std::mem::transmute::<HitTest, _>(hit_test);
            let original = ffi::method_setImplementation(method.cast_mut(), ours).expect("an original hitTest:");
            let _ = ORIGINAL.set(std::mem::transmute::<objc2::runtime::Imp, HitTest>(original));
        });
    }

    /// WKWebView insets its content by the titlebar height when it sits under a
    /// full-size-content titlebar (Tauri's windows are FullSizeContentView), so
    /// CSS y=0 would be 32pt below the view's top and every rect the interface
    /// reports would be off by that much. Pin the insets to zero.
    pub unsafe fn zero_insets(view: *mut AnyObject) {
        unsafe {
            if msg_send![view, respondsToSelector: sel!(_setAutomaticallyAdjustsContentInsets:)] {
                let _: () = msg_send![view, _setAutomaticallyAdjustsContentInsets: false];
            }
            if msg_send![view, respondsToSelector: sel!(setObscuredContentInsets:)] {
                let zero = objc2_foundation::NSEdgeInsets { top: 0., left: 0., bottom: 0., right: 0. };
                let _: () = msg_send![view, setObscuredContentInsets: zero];
            }
        }
    }

    pub unsafe fn snapshot(view: *mut WKWebView, done: Box<dyn FnOnce(Result<Vec<u8>, String>)>) {
        let done = std::cell::Cell::new(Some(done));
        let block = RcBlock::new(move |image: *mut NSImage, error: *mut NSError| {
            let Some(done) = done.take() else { return };
            let r = unsafe {
                if image.is_null() {
                    Err(error.as_ref().map(|e| e.localizedDescription().to_string()).unwrap_or("no image".into()))
                } else {
                    (*image)
                        .TIFFRepresentation()
                        .and_then(|tiff| NSBitmapImageRep::imageRepWithData(&tiff))
                        .and_then(|rep| rep.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new()))
                        .map(|png| png.to_vec())
                        .ok_or_else(|| "encoding".to_string())
                }
            };
            done(r);
        });
        unsafe {
            let config = WKSnapshotConfiguration::new(objc2::MainThreadMarker::new_unchecked());
            (*view).takeSnapshotWithConfiguration_completionHandler(Some(&config), &block);
        }
    }
}
