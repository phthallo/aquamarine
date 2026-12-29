//! The requests that wait for the model. A question goes ahead of passages,
//! between two texts of the same request too.
use std::collections::VecDeque;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::{Condvar, Mutex, MutexGuard, PoisonError};

use tokio::sync::oneshot;

use crate::model::Model;

const QUESTIONS: usize = 8;
const PASSAGES: usize = 4;

pub type Answer = Result<Vec<Vec<f32>>, &'static str>;

struct Job {
    question: bool,
    texts: VecDeque<String>,
    vectors: Vec<Vec<f32>>,
    reply: oneshot::Sender<Answer>,
}

#[derive(Default)]
struct Waiting {
    questions: VecDeque<Job>,
    passages: VecDeque<Job>,
    stopped: bool,
}

#[derive(Default)]
pub struct Line {
    waiting: Mutex<Waiting>,
    changed: Condvar,
}

impl Line {
    fn lock(&self) -> MutexGuard<'_, Waiting> {
        self.waiting.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// None when too many requests wait already, or the service is stopping.
    pub fn join(&self, question: bool, texts: Vec<String>) -> Option<oneshot::Receiver<Answer>> {
        let mut waiting = self.lock();
        let stopped = waiting.stopped;
        let (jobs, most) = if question {
            (&mut waiting.questions, QUESTIONS)
        } else {
            (&mut waiting.passages, PASSAGES)
        };
        jobs.retain(|job| !job.reply.is_closed());
        if stopped || jobs.len() >= most {
            return None;
        }
        let (reply, answer) = oneshot::channel();
        jobs.push_back(Job {
            question,
            texts: texts.into(),
            vectors: Vec::new(),
            reply,
        });
        self.changed.notify_one();
        Some(answer)
    }

    /// Drops what waits. The text being read is finished.
    pub fn stop(&self) {
        let mut waiting = self.lock();
        waiting.stopped = true;
        waiting.questions.clear();
        waiting.passages.clear();
        self.changed.notify_all();
    }

    pub fn work(&self, model: &Model) {
        while let Some(mut job) = self.next() {
            // Whoever asked may be gone.
            if job.reply.is_closed() {
                continue;
            }
            if let Some(text) = job.texts.pop_front() {
                let prefix = if job.question { "query: " } else { "passage: " };
                let vector = catch_unwind(AssertUnwindSafe(|| model.vector(prefix, &text)))
                    .unwrap_or(Err("the model crashed"));
                match vector {
                    Ok(vector) => job.vectors.push(vector),
                    Err(error) => {
                        eprintln!("a text of {} characters: {error}", text.chars().count());
                        let _ = job.reply.send(Err(error));
                        continue;
                    }
                }
            }
            if job.texts.is_empty() {
                let _ = job.reply.send(Ok(job.vectors));
            } else {
                self.back(job);
            }
        }
    }

    fn next(&self) -> Option<Job> {
        let mut waiting = self.lock();
        loop {
            if waiting.stopped {
                return None;
            }
            let job = waiting.questions.pop_front();
            if let Some(job) = job.or_else(|| waiting.passages.pop_front()) {
                return Some(job);
            }
            waiting = self
                .changed
                .wait(waiting)
                .unwrap_or_else(PoisonError::into_inner);
        }
    }

    fn back(&self, job: Job) {
        let mut waiting = self.lock();
        if !waiting.stopped {
            // Only passages come back: a question is one text.
            waiting.passages.push_front(job);
            self.changed.notify_one();
        }
    }
}
