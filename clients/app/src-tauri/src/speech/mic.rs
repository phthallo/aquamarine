// The default microphone, as mono sound at 16 kHz. PipeWire and PulseAudio
// answer as ALSA's "default" device. The sound is only in memory here.
use super::Failure;
use alsa::pcm::{Access, Format, HwParams, IO, PCM};
use alsa::{Direction, ValueOr};
use std::f64::consts::PI;

pub const RATE: usize = 16_000;
// A microphone that gives nothing for 5 seconds is gone. A headset may take two
// to change to its microphone.
const SILENT_READS: u32 = 50;
const READ_MS: u32 = 100;

pub struct Mic {
    pcm: PCM,
    float: bool,
    channels: usize,
    to_16k: Resampler,
    empty: u32,
}

fn failure(error: alsa::Error) -> Failure {
    match error.errno() {
        libc::EBUSY | libc::EAGAIN => Failure::Busy,
        libc::EACCES | libc::EPERM => Failure::Refused,
        _ => Failure::NoMicrophone,
    }
}

impl Mic {
    pub fn open() -> Result<Mic, Failure> {
        let pcm = PCM::new("default", Direction::Capture, true).map_err(failure)?;
        let (float, channels, rate) = configure(&pcm).map_err(failure)?;
        pcm.start().map_err(failure)?;
        Ok(Mic {
            pcm,
            float,
            channels,
            to_16k: Resampler::new(rate),
            empty: 0,
        })
    }

    // The next sound, after at most READ_MS. Empty when there is none yet.
    pub fn read(&mut self) -> Result<Vec<f32>, Failure> {
        let read =
            self.pcm
                .wait(Some(READ_MS))
                .and_then(|ready| if ready { self.take() } else { Ok(Vec::new()) });
        let sound = match read {
            Ok(sound) => sound,
            Err(e) if e.errno() == libc::EAGAIN => Vec::new(),
            // The computer was too busy to read in time: some sound is lost.
            Err(e) if e.errno() == libc::EPIPE => {
                self.pcm
                    .prepare()
                    .and_then(|_| self.pcm.start())
                    .map_err(|_| Failure::Stopped)?;
                Vec::new()
            }
            // Unplugged, or the computer slept.
            Err(_) => return Err(Failure::Stopped),
        };
        self.empty = if sound.is_empty() { self.empty + 1 } else { 0 };
        if self.empty > SILENT_READS {
            return Err(Failure::Stopped);
        }
        Ok(self.to_16k.push(&sound))
    }

    fn take(&self) -> alsa::Result<Vec<f32>> {
        if self.float {
            mono(&self.pcm.io_f32()?, self.channels, |s| s)
        } else {
            mono(&self.pcm.io_i16()?, self.channels, |s| {
                f32::from(s) / 32_768.0
            })
        }
    }
}

fn configure(pcm: &PCM) -> alsa::Result<(bool, usize, u32)> {
    let hw = HwParams::any(pcm)?;
    hw.set_access(Access::RWInterleaved)?;
    let float = hw.set_format(Format::s16()).is_err();
    if float {
        hw.set_format(Format::float())?;
    }
    let channels = hw.set_channels_near(1)?;
    let rate = hw.set_rate_near(48_000, ValueOr::Nearest)?;
    hw.set_buffer_time_near(500_000, ValueOr::Nearest)?;
    hw.set_period_time_near(20_000, ValueOr::Nearest)?;
    pcm.hw_params(&hw)?;
    Ok((float, channels as usize, rate))
}

fn mono<S: Copy + Default>(
    io: &IO<S>,
    channels: usize,
    level: impl Fn(S) -> f32,
) -> alsa::Result<Vec<f32>> {
    let mut frames = vec![S::default(); 4096 * channels];
    let read = io.readi(&mut frames)?;
    Ok(frames[..read * channels]
        .chunks(channels)
        .map(|f| f.iter().map(|&s| level(s)).sum::<f32>() / channels as f32)
        .collect())
}

// Any rate to 16 kHz, with a low-pass filter so that higher sounds don't fold
// into speech. The output falls on `phases` places between two input samples.
struct Resampler {
    // Input samples for `phases` output samples.
    step: usize,
    phases: usize,
    // One filter for each phase, `taps` long.
    filters: Vec<f32>,
    taps: usize,
    input: Vec<f32>,
    phase: usize,
}

impl Resampler {
    fn new(rate: u32) -> Resampler {
        let rate = rate as usize;
        let shared = gcd(rate, RATE);
        let (step, phases) = (rate / shared, RATE / shared);
        // Of the input's rate, just under half of the lower one.
        let cutoff = 0.46 * RATE.min(rate) as f64 / rate as f64;
        let half = (8.0 / cutoff).ceil() as usize;
        let taps = 2 * half;
        let mut filters = Vec::with_capacity(taps * phases);
        for phase in 0..phases {
            let at = half as f64 - 1.0 + phase as f64 / phases as f64;
            let filter: Vec<f64> = (0..taps)
                .map(|k| {
                    let x = k as f64 - at;
                    let sinc = if x.abs() < 1e-9 {
                        2.0 * cutoff
                    } else {
                        (2.0 * PI * cutoff * x).sin() / (PI * x)
                    };
                    sinc * (0.5 + 0.5 * (PI * x / half as f64).cos())
                })
                .collect();
            let sum: f64 = filter.iter().sum();
            filters.extend(filter.iter().map(|f| (f / sum) as f32));
        }
        Resampler {
            step,
            phases,
            filters,
            taps,
            input: Vec::new(),
            phase: 0,
        }
    }

    fn push(&mut self, sound: &[f32]) -> Vec<f32> {
        self.input.extend_from_slice(sound);
        let mut out = Vec::with_capacity(sound.len() * self.phases / self.step + 1);
        let mut start = 0;
        while start + self.taps <= self.input.len() {
            let filter = &self.filters[self.phase * self.taps..][..self.taps];
            out.push(
                filter
                    .iter()
                    .zip(&self.input[start..])
                    .map(|(f, s)| f * s)
                    .sum(),
            );
            self.phase += self.step;
            start += self.phase / self.phases;
            self.phase %= self.phases;
        }
        self.input.drain(..start.min(self.input.len()));
        out
    }
}

fn gcd(a: usize, b: usize) -> usize {
    if b == 0 {
        a
    } else {
        gcd(b, a % b)
    }
}
