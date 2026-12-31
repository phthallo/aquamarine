// The speech model: whisper.cpp's multilingual base model, from a release of
// its own in Aquamarine's repository. .github/workflows/speech-model.yml reads
// the address and the sum here.
use super::Failure;
use sha2::{Digest, Sha256};
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;
use tauri_plugin_http::reqwest::{self, header, redirect, StatusCode};

const ADDRESS: &str =
    "https://github.com/phthallo/aquamarine/releases/download/speech-model-1/ggml-base.bin";
const SHA256: &str = "60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe";
const NAME: &str = "ggml-base.bin";
// Left free on the disk after the download.
const SPARE: u64 = 100 << 20;
// No answer for this long breaks the download off.
const WAIT: Duration = Duration::from_secs(30);

fn file(dir: &Path) -> PathBuf {
    dir.join(NAME)
}

fn part(dir: &Path) -> PathBuf {
    dir.join(format!("{NAME}.part"))
}

pub fn ready(dir: &Path) -> bool {
    file(dir).is_file()
}

// What the model or a broken download of it takes on the disk.
pub fn size(dir: &Path) -> u64 {
    [file(dir), part(dir)]
        .iter()
        .filter_map(|p| fs::metadata(p).ok())
        .map(|m| m.len())
        .sum()
}

pub fn remove(dir: &Path) -> io::Result<()> {
    remove_part(dir)?;
    delete(&file(dir))
}

pub fn remove_part(dir: &Path) -> io::Result<()> {
    delete(&part(dir))
}

fn delete(path: &Path) -> io::Result<()> {
    match fs::remove_file(path) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

// The model's file, once its sum is right. A wrong one is deleted.
pub fn checked(dir: &Path) -> Result<PathBuf, Failure> {
    let path = file(dir);
    match sum(&path) {
        Ok(sum) if sum == SHA256 => Ok(path),
        Ok(_) => {
            let _ = fs::remove_file(&path);
            Err(Failure::Damaged)
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => Err(Failure::Missing),
        Err(_) => Err(Failure::Stopped),
    }
}

fn sum(path: &Path) -> io::Result<String> {
    let mut file = File::open(path)?;
    let mut hash = Sha256::new();
    let mut bytes = vec![0; 1 << 20];
    loop {
        match file.read(&mut bytes)? {
            0 => return Ok(hash.finalize().iter().map(|b| format!("{b:02x}")).collect()),
            n => hash.update(&bytes[..n]),
        }
    }
}

// How far a download is, in bytes. `total` is 0 until the server answers.
#[derive(Default)]
pub struct Progress {
    pub done: AtomicU64,
    pub total: AtomicU64,
}

// Downloads the model, from where the last try broke off. What a broken
// download has stays for the next try.
pub async fn download(dir: &Path, progress: &Progress) -> Result<(), Failure> {
    let result = fetch(dir, progress).await;
    if matches!(result, Err(Failure::DiskFull | Failure::Damaged)) {
        let _ = remove_part(dir);
    }
    result
}

async fn fetch(dir: &Path, progress: &Progress) -> Result<(), Failure> {
    fs::create_dir_all(dir).map_err(written)?;
    let part = part(dir);
    let mut have = fs::metadata(&part).map_or(0, |m| m.len());
    let mut answer = ask(have).await?;
    // The part is not the start of the file that is there now.
    if have > 0 && answer.status() == StatusCode::RANGE_NOT_SATISFIABLE {
        have = 0;
        answer = ask(0).await?;
    }
    match answer.status() {
        StatusCode::PARTIAL_CONTENT if starts_at(&answer, have) => {}
        StatusCode::OK => have = 0,
        _ => return Err(Failure::NotDownloaded),
    }
    let left = answer.content_length().ok_or(Failure::NotDownloaded)?;
    progress.total.store(have + left, Ordering::Relaxed);
    progress.done.store(have, Ordering::Relaxed);
    if free_space(dir).is_some_and(|free| free < left + SPARE) {
        return Err(Failure::DiskFull);
    }
    let mut out = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&part)
        .map_err(written)?;
    // A second copy of the app downloads to the same file.
    out.try_lock().map_err(|_| Failure::NotDownloaded)?;
    out.set_len(have).map_err(written)?;
    while let Some(bytes) = answer.chunk().await.map_err(|_| Failure::NotDownloaded)? {
        out.write_all(&bytes).map_err(written)?;
        progress
            .done
            .fetch_add(bytes.len() as u64, Ordering::Relaxed);
    }
    out.sync_all().map_err(written)?;
    if sum(&part).map_err(written)? != SHA256 {
        return Err(Failure::Damaged);
    }
    fs::rename(&part, file(dir)).map_err(written)
}

async fn ask(from: u64) -> Result<reqwest::Response, Failure> {
    // GitHub sends the reader of a release file on to its file store.
    let own = redirect::Policy::custom(|next| {
        let host = next.url().host_str().unwrap_or_default();
        let github = host == "github.com" || host.ends_with(".githubusercontent.com");
        if github && next.url().scheme() == "https" && next.previous().len() < 5 {
            next.follow()
        } else {
            next.stop()
        }
    });
    let client = reqwest::Client::builder()
        .redirect(own)
        .connect_timeout(WAIT)
        .read_timeout(WAIT)
        .build()
        .map_err(|_| Failure::NotDownloaded)?;
    let mut request = client.get(ADDRESS);
    if from > 0 {
        request = request.header(header::RANGE, format!("bytes={from}-"));
    }
    request.send().await.map_err(|_| Failure::NotDownloaded)
}

fn starts_at(answer: &reqwest::Response, from: u64) -> bool {
    let range = answer
        .headers()
        .get(header::CONTENT_RANGE)
        .and_then(|v| v.to_str().ok());
    range.is_some_and(|r| r.starts_with(&format!("bytes {from}-")))
}

fn written(error: io::Error) -> Failure {
    match error.kind() {
        io::ErrorKind::StorageFull | io::ErrorKind::QuotaExceeded => Failure::DiskFull,
        _ => Failure::NotDownloaded,
    }
}

fn free_space(dir: &Path) -> Option<u64> {
    let path = std::ffi::CString::new(dir.as_os_str().as_bytes()).ok()?;
    let mut disk = std::mem::MaybeUninit::<libc::statvfs>::uninit();
    let read = unsafe { libc::statvfs(path.as_ptr(), disk.as_mut_ptr()) } == 0;
    read.then(|| unsafe { disk.assume_init() })
        .map(|d| d.f_bavail * d.f_frsize)
}
