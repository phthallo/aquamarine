// whisper.cpp with the model from model.rs.
use super::model;
use super::Failure;
use std::ffi::c_void;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use whisper_rs::{FullParams, SamplingStrategy, WhisperContext, WhisperContextParameters};

// What the model and one pass take, with some to spare. whisper.cpp ends the
// whole app when it gets no memory.
const MEMORY_MB: u64 = 600;
// More threads than this gain little.
const THREADS: usize = 8;
// A quick speaker says fewer pieces of words than this in a second.
const TOKENS_A_SECOND: usize = 12;

// The processor instructions that .cargo/config.toml builds whisper.cpp with.
pub fn supported() -> bool {
    #[cfg(target_arch = "x86_64")]
    return std::arch::is_x86_feature_detected!("avx2")
        && std::arch::is_x86_feature_detected!("fma")
        && std::arch::is_x86_feature_detected!("f16c");
    #[cfg(not(target_arch = "x86_64"))]
    true
}

pub struct Whisper(WhisperContext);

impl Whisper {
    pub fn load(dir: &Path) -> Result<Whisper, Failure> {
        // It prints what it does otherwise.
        whisper_rs::install_logging_hooks();
        if free_memory_mb().is_some_and(|free| free < MEMORY_MB) {
            return Err(Failure::Memory);
        }
        let path = model::checked(dir)?;
        let mut params = WhisperContextParameters::default();
        // Slower than without it on a processor.
        params.use_gpu(false).flash_attn(false);
        WhisperContext::new_with_params(path, params)
            .map(Whisper)
            .map_err(|_| Failure::Stopped)
    }

    // The words in one piece of sound, or none. Gives up soon after `stop`.
    pub fn text(
        &self,
        sound: Vec<f32>,
        language: Option<&str>,
        stop: &AtomicBool,
    ) -> Result<String, Failure> {
        let seconds = sound.len() / super::mic::RATE + 1;
        let mut params = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
        let threads = std::thread::available_parallelism().map_or(2, |n| n.get().min(THREADS));
        params.set_n_threads(threads as i32);
        params.set_language(Some(language.unwrap_or("auto")));
        params.set_no_context(true);
        params.set_no_timestamps(true);
        params.set_single_segment(true);
        params.set_max_tokens((seconds * TOKENS_A_SECOND + 16) as i32);
        // [MUSIC], (coughs) and the like.
        params.set_suppress_nst(true);
        // A doubtful answer is tried again at most twice.
        params.set_temperature_inc(0.5);
        params.set_print_progress(false);
        params.set_print_realtime(false);
        params.set_print_timestamps(false);
        // Not set_abort_callback_safe, which hands the closure over as another
        // type than it reads. `stop` outlives the call to `full`.
        unsafe {
            params.set_abort_callback(Some(stopped));
            params.set_abort_callback_user_data(std::ptr::from_ref(stop).cast_mut().cast());
        }
        // Made for each pass, so that nothing of the last one stays in memory.
        let mut state = self.0.create_state().map_err(|_| Failure::Stopped)?;
        let done = state.full(params, &sound);
        if stop.load(Ordering::Relaxed) {
            return Ok(String::new());
        }
        done.map_err(|_| Failure::Stopped)?;
        let mut text = String::new();
        for segment in state.as_iter() {
            text.push_str(&segment.to_str_lossy().map_err(|_| Failure::Stopped)?);
        }
        Ok(clean(&text))
    }
}

unsafe extern "C" fn stopped(stop: *mut c_void) -> bool {
    (*stop.cast::<AtomicBool>()).load(Ordering::Relaxed)
}

// One line. What whisper puts in brackets or between notes is a sound and not
// words, and an answer that goes round in circles is made up.
fn clean(text: &str) -> String {
    let words: Vec<&str> = text.split_whitespace().collect();
    let line = words.join(" ");
    let sound = [('[', ']'), ('(', ')'), ('*', '*'), ('♪', '♪')]
        .iter()
        .any(|&(open, close)| line.starts_with(open) && line.ends_with(close));
    let circles = (1..=words.len() / 4).any(|n| {
        let same = words.chunks(n).take_while(|c| *c == &words[..n]).count();
        same >= 4 && same * n >= 8
    });
    if sound || circles || !line.chars().any(char::is_alphanumeric) {
        return String::new();
    }
    line
}

// whisper's name for the language of a tag such as "en-AU", or none when it
// has none, and then it finds out for itself.
pub fn language(tag: &str) -> Option<&'static str> {
    let base = tag
        .split(['-', '_'])
        .next()
        .unwrap_or_default()
        .to_lowercase();
    let name = match base.as_str() {
        "nb" => "no",
        "fil" => "tl",
        "jv" => "jw",
        other => other,
    };
    (!name.is_empty() && !name.contains('\0'))
        .then(|| whisper_rs::get_lang_id(name))
        .flatten()
        .and_then(whisper_rs::get_lang_str)
}

fn free_memory_mb() -> Option<u64> {
    let info = std::fs::read_to_string("/proc/meminfo").ok()?;
    let line = info.lines().find_map(|l| l.strip_prefix("MemAvailable:"))?;
    line.trim()
        .trim_end_matches("kB")
        .trim()
        .parse::<u64>()
        .ok()
        .map(|kb| kb / 1024)
}
