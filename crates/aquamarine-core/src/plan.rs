//! Free time and estimates, for autoplan (server `routes/tasks.rs`), the
//! Today timeline (`clients/app/src/today_timeline.ts`, through
//! aquamarine-wasm) and routine step predictions (server
//! `routes/routines.rs`). Instants and lengths are plain integers in any one
//! unit the caller picks, so the server can keep microseconds and the client
//! milliseconds.

/// A stretch of free time: where it starts and how long it is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Gap {
    pub at: i64,
    pub length: i64,
}

/// The free gaps from `from` to `until` around the `busy` (start, end)
/// stretches, in time order, each at least `min_length` long. After each
/// busy stretch, `pad` is kept free before the next gap may start; a stretch
/// that ends by `from` is not in the way and adds no pad.
pub fn free_gaps(
    from: i64,
    until: i64,
    busy: &[(i64, i64)],
    pad: i64,
    min_length: i64,
) -> Vec<Gap> {
    let mut sorted = busy.to_vec();
    sorted.sort_by_key(|(start, _)| *start);
    let mut gaps = Vec::new();
    let mut cursor = from;
    for (start, end) in sorted {
        if end <= cursor {
            continue;
        }
        if start >= until {
            break;
        }
        if start - cursor >= min_length {
            gaps.push(Gap {
                at: cursor,
                length: start - cursor,
            });
        }
        cursor = cursor.max(end + pad);
    }
    if until - cursor >= min_length {
        gaps.push(Gap {
            at: cursor,
            length: until - cursor,
        });
    }
    gaps
}

/// `Planner#free_slot`: the start of the first gap of `length` from `from`
/// that ends by `until`.
pub fn free_slot(from: i64, until: i64, busy: &[(i64, i64)], pad: i64, length: i64) -> Option<i64> {
    free_gaps(from, until, busy, pad, length)
        .first()
        .map(|gap| gap.at)
}

/// An estimate from past actuals: the median of `samples` once there are
/// two, else `fallback`. An even count rounds the middle pair's mean half
/// away from zero.
pub fn estimate(fallback: i64, samples: &[i64]) -> i64 {
    if samples.len() < 2 {
        return fallback;
    }
    let mut sorted = samples.to_vec();
    sorted.sort_unstable();
    let mid = sorted.len() / 2;
    if sorted.len() % 2 == 1 {
        sorted[mid]
    } else {
        ((sorted[mid - 1] + sorted[mid]) as f64 / 2.0).round() as i64
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pads_only_after_busy_time_that_is_in_the_way() {
        // Ends exactly at `from`: no pad. Two overlapping stretches: the gap
        // starts after the later end, padded.
        let busy = [(0, 100), (120, 200), (150, 300)];
        assert_eq!(
            free_gaps(100, 1000, &busy, 5, 10),
            [
                Gap {
                    at: 100,
                    length: 20
                },
                Gap {
                    at: 305,
                    length: 695
                }
            ]
        );
        assert_eq!(free_slot(100, 1000, &busy, 5, 30), Some(305));
    }
}
