// Cuts the microphone's sound at the pauses. Sound that is not a voice is
// dropped here, because whisper makes up sentences for it.
use super::mic::RATE;
use std::collections::VecDeque;

// 20 ms.
const FRAME: usize = RATE / 50;
// The quietest frame of the last 3 seconds is the noise of the room.
const ROOM: usize = 150;
// Speech is this many times stronger than that noise (8 dB), and never
// quieter than -60 dB.
const LOUDER: f32 = 6.0;
const QUIETEST: f32 = 1e-6;
// Kept from before the first tone and after the last one, for sounds without
// a tone such as "s" and "t".
const BEFORE: usize = 15;
const AFTER: usize = 15;
// 0.8 seconds without a tone end a sentence, whatever the keyboard does.
const PAUSE: usize = 40;
// The least a word needs: 80 ms of a voice's tone.
const VOICED: usize = 4;
// whisper takes 30 seconds at once. A longer sentence is cut at the quietest
// place of its last 8 seconds.
pub const LONGEST: usize = 25 * RATE;
const CUT_WITHIN: usize = 400;

#[derive(Default)]
pub struct Sentences {
    // Less than one frame.
    rest: Vec<f32>,
    room: VecDeque<f32>,
    sound: Vec<f32>,
    // The strength of each frame in `sound`.
    levels: Vec<f32>,
    // Frames with a voice's tone, and frames since the last one.
    voiced: usize,
    quiet: usize,
}

impl Sentences {
    // Takes the next sound and gives the sentences that ended in it.
    pub fn push(&mut self, sound: &[f32]) -> Vec<Vec<f32>> {
        self.rest.extend_from_slice(sound);
        let whole = self.rest.len() / FRAME * FRAME;
        let frames: Vec<f32> = self.rest.drain(..whole).collect();
        frames
            .chunks(FRAME)
            .filter_map(|frame| self.frame(frame))
            .collect()
    }

    // The sentence that was still going on.
    pub fn finish(&mut self) -> Option<Vec<f32>> {
        self.end()
    }

    fn frame(&mut self, frame: &[f32]) -> Option<Vec<f32>> {
        let level = strength(frame);
        self.room.push_back(level);
        if self.room.len() > ROOM {
            self.room.pop_front();
        }
        let noise = self.room.iter().copied().fold(f32::MAX, f32::min);
        self.sound.extend_from_slice(frame);
        self.levels.push(level);
        let from = self.sound.len().saturating_sub(2 * FRAME);
        if level > (noise * LOUDER).max(QUIETEST) && has_tone(&self.sound[from..]) {
            self.voiced += 1;
            self.quiet = 0;
        } else {
            self.quiet += 1;
        }
        if self.voiced == 0 {
            self.keep_last(BEFORE);
            return None;
        }
        if self.quiet >= PAUSE {
            return self.end();
        }
        (self.sound.len() >= LONGEST).then(|| self.cut())
    }

    fn end(&mut self) -> Option<Vec<f32>> {
        let heard = self.voiced >= VOICED;
        let mut sound = std::mem::take(&mut self.sound);
        self.levels.clear();
        let quiet = self.quiet.saturating_sub(AFTER) * FRAME;
        (self.voiced, self.quiet) = (0, 0);
        sound.truncate(sound.len().saturating_sub(quiet));
        heard.then_some(sound)
    }

    fn cut(&mut self) -> Vec<f32> {
        let first = self.levels.len() - CUT_WITHIN;
        let quietest = (first..self.levels.len() - 2)
            .min_by(|&a, &b| {
                let around = |at: usize| self.levels[at - 2..=at + 2].iter().sum::<f32>();
                around(a).total_cmp(&around(b))
            })
            .unwrap_or(first);
        let after = self.sound.split_off(quietest * FRAME);
        self.levels.drain(..quietest);
        // The rest goes on as speech, so its last word is not dropped for
        // being short.
        self.voiced = VOICED;
        std::mem::replace(&mut self.sound, after)
    }

    fn keep_last(&mut self, frames: usize) {
        let extra = self.levels.len().saturating_sub(frames);
        self.levels.drain(..extra);
        self.sound.drain(..extra * FRAME);
    }
}

// Without what is constant or changes slowly, such as hum and handling noise.
fn strength(frame: &[f32]) -> f32 {
    let mean = frame.iter().sum::<f32>() / frame.len() as f32;
    let (mut low, mut sum) = (0.0, 0.0);
    for s in frame {
        let s = s - mean;
        low += 0.05 * (s - low);
        sum += (s - low) * (s - low);
    }
    sum / frame.len() as f32
}

// A voice repeats itself 70 to 400 times a second. Keys, breath, wind and fans
// don't. A rumble is like itself at every short distance, so the likeness has
// to fall first.
fn has_tone(sound: &[f32]) -> bool {
    let mean = sound.iter().sum::<f32>() / sound.len() as f32;
    let s: Vec<f32> = sound.iter().map(|x| x - mean).collect();
    let likeness = |lag: usize| {
        let (a, b) = (&s[lag..], &s[..s.len() - lag]);
        let both: f32 = a.iter().zip(b).map(|(x, y)| x * y).sum();
        let power = |x: &[f32]| x.iter().map(|v| v * v).sum::<f32>();
        both / (power(a) * power(b)).sqrt().max(f32::MIN_POSITIVE)
    };
    let last = (RATE / 70).min(s.len() / 2);
    let Some(fallen) = (1..last).find(|&lag| likeness(lag) < 0.3) else {
        return false;
    };
    (fallen.max(RATE / 400)..=last).any(|lag| likeness(lag) > 0.6)
}
