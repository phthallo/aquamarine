// Secrets pass through buffers this code does not own, such as IPC payloads,
// JSON strings and the system webview's own copies in this process. Freed
// heap memory is overwritten so they do not outlive their use.

#[cfg(all(target_os = "linux", target_env = "gnu"))]
pub fn harden() {
    // glibc fills each freed block with this byte. Rust's allocator and the
    // WebKitGTK code in this process both allocate through glibc.
    unsafe { libc::mallopt(libc::M_PERTURB, 0x5a) };
    // No core dumps, and other processes of this user cannot attach to this
    // one or read its memory. Release builds only, so a debugger still works.
    #[cfg(not(debug_assertions))]
    unsafe {
        libc::prctl(libc::PR_SET_DUMPABLE, 0);
    }
}

#[cfg(not(all(target_os = "linux", target_env = "gnu")))]
pub fn harden() {}

// Elsewhere only Rust's own frees can be wiped; the system webview's
// copies are freed by its own allocator.
#[cfg(not(all(target_os = "linux", target_env = "gnu")))]
mod wipe_on_free {
    use std::alloc::{GlobalAlloc, Layout, System};

    struct WipeOnFree;

    // The default `realloc` frees the old block through `dealloc`, so it is
    // wiped too.
    unsafe impl GlobalAlloc for WipeOnFree {
        unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
            System.alloc(layout)
        }
        unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
            System.alloc_zeroed(layout)
        }
        unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
            // Called through a volatile load so the compiler cannot treat
            // the writes as dead before the free and drop them.
            static WIPE: unsafe fn(*mut u8, u8, usize) = std::ptr::write_bytes::<u8>;
            std::ptr::read_volatile(&WIPE)(ptr, 0, layout.size());
            System.dealloc(ptr, layout)
        }
    }

    #[global_allocator]
    static ALLOCATOR: WipeOnFree = WipeOnFree;
}
