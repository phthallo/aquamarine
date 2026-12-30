//! The scheduler behind Autoplan (server `routes/tasks.rs`): places open
//! tasks into the free time of work days. The caller works out the days
//! (work hours in the workspace's zone, what is already busy) and each
//! task's length, from its own length, its estimate (`crate::estimate`) or
//! the default; this module decides the order and the times. Instants and
//! lengths are integers in one unit the caller picks, as in `crate::plan`,
//! and days are labels that increase with the date, so a day that is 23 or
//! 25 hours long changes nothing here.

use std::collections::HashSet;

use crate::plan::free_slot;

/// One work day's free time.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Day {
    /// The day's label: any number that increases by date, such as days
    /// since some epoch. Due dates and `Input::today` use the same labels.
    pub date: i64,
    /// The earliest a kept time (`Task::at`) may start: the work start, or
    /// for today a little before `cursor`, so a time from a preview made
    /// just before the cursor moved still applies.
    pub open: i64,
    /// Where the search for a gap starts: the work start, or for today the
    /// current time when that is later. It only moves forward.
    pub cursor: i64,
    /// The work end.
    pub end: i64,
    /// Work start to work end, whatever is already on the day.
    pub window: i64,
    /// What is already on the day, as (start, end).
    pub busy: Vec<(i64, i64)>,
    /// The member's best hours on the day, as (start, end), for a
    /// `Task::long` one.
    pub best: Option<(i64, i64)>,
}

/// An open task to place.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Task<Id> {
    pub id: Id,
    /// How long it takes.
    pub length: i64,
    /// Higher goes first.
    pub priority: i64,
    /// The label of its due day.
    pub due: Option<i64>,
    /// Its place in its list, the tie-break after the due day.
    pub position: i64,
    /// Snoozed until then: placed no earlier.
    pub wakes: Option<i64>,
    /// Starts no earlier: the end of a blocker that already has a time.
    pub after: Option<i64>,
    /// Ends by then: the start of a task it blocks that already has a time.
    pub before: Option<i64>,
    /// The tasks of this plan to place first. Ids that are not among the
    /// plan's tasks are ignored.
    pub blocked_by: Vec<Id>,
    /// A time to keep while it is still free, from an earlier preview.
    pub at: Option<i64>,
    /// Goes into its day's best hours first (`Day::best`).
    pub long: bool,
}

impl<Id> Task<Id> {
    /// A task of `length` with nothing else set.
    pub fn new(id: Id, length: i64) -> Self {
        Self {
            id,
            length,
            priority: 0,
            due: None,
            position: 0,
            wakes: None,
            after: None,
            before: None,
            blocked_by: Vec::new(),
            at: None,
            long: false,
        }
    }
}

/// What to plan.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Input<Id> {
    /// The label of today: an overdue task may only go on today.
    pub today: i64,
    /// Kept free after each placed task and each busy stretch.
    pub gap: i64,
    /// The work days in the range, in date order, days already past left out.
    pub days: Vec<Day>,
    pub tasks: Vec<Task<Id>>,
    /// A task snoozed until this or later is left out without a word.
    pub horizon: Option<i64>,
    /// Replan: a task already past due may go on any day of the range, not
    /// only today. A task due today or later still goes no later than its
    /// due day.
    pub overdue_later: bool,
}

/// Why a task was left unplaced.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Unplaced {
    /// Longer than the work hours of every day in the range.
    TooLong,
    /// No day in the range has a free gap that long.
    NoRoom,
    /// The work hours of every day in the range are already over.
    HoursOver,
    /// No day in the range is a work day.
    NoWorkDays,
    /// No free gap on a day up to its due date, or today when it is overdue.
    DueDate,
    /// No free gap that ends before a task it blocks starts.
    Blocks,
    /// A task it waits for was not placed, or the tasks wait for each other.
    Blocked,
    /// The member's hours without AI cover the work hours of every day in the
    /// range, which only the caller knows.
    AiHours,
}

impl Unplaced {
    /// The reason as the API spells it.
    pub fn code(self) -> &'static str {
        match self {
            Unplaced::TooLong => "too_long",
            Unplaced::NoRoom => "no_room",
            Unplaced::HoursOver => "hours_over",
            Unplaced::NoWorkDays => "no_work_days",
            Unplaced::DueDate => "due_date",
            Unplaced::Blocks => "blocks",
            Unplaced::Blocked => "blocked",
            Unplaced::AiHours => "ai_hours",
        }
    }
}

/// The longest length an estimate may give a task.
pub const MAX_ESTIMATE: i64 = 1440;

/// A task this many minutes long or longer goes into the member's best hours
/// first.
pub const LONG_MINUTES: i64 = 60;

/// The length a task is planned for: its own, else its estimate from
/// similar done tasks (1 to `MAX_ESTIMATE`), else `default`.
pub fn length(own: Option<i64>, estimate: Option<i64>, default: i64) -> i64 {
    own.unwrap_or_else(|| estimate.map_or(default, |m| m.clamp(1, MAX_ESTIMATE)))
}

/// The scheduler's answer, each list in the order it decided.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Plan<Id> {
    pub placed: Vec<(Id, i64)>,
    pub unplaced: Vec<(Id, Unplaced)>,
    /// Tasks sent with a time (`Task::at`) that was no longer free.
    pub moved: Vec<Id>,
}

/// Places `input.tasks`: highest priority first, nearest due day first,
/// undated last, then by position and id, except that a task goes after
/// the tasks it is blocked by. Each takes the earliest work day it fits.
/// A dated task is never placed after its due day; an overdue one only on
/// today. Tasks with a kept time (`Task::at`) are pinned first, each while
/// its time is free; the others, and those whose time was taken, are
/// placed after. Last, each day's best hours go to a long task already
/// placed on that day (`use_best_hours`).
pub fn schedule<Id: Copy + Ord + std::hash::Hash>(input: Input<Id>) -> Plan<Id> {
    let Input {
        today,
        gap,
        mut days,
        tasks,
        horizon,
        overdue_later,
    } = input;
    let mut tasks: Vec<Task<Id>> = tasks
        .into_iter()
        .filter(|t| horizon.is_none_or(|h| t.wakes.is_none_or(|w| w < h)))
        .collect();
    tasks.sort_by(|a, b| {
        b.priority
            .cmp(&a.priority)
            .then_with(|| match (a.due, b.due) {
                (Some(x), Some(y)) => x.cmp(&y),
                (Some(_), None) => std::cmp::Ordering::Less,
                (None, Some(_)) => std::cmp::Ordering::Greater,
                (None, None) => std::cmp::Ordering::Equal,
            })
            .then_with(|| a.position.cmp(&b.position))
            .then_with(|| a.id.cmp(&b.id))
    });
    let ids: HashSet<Id> = tasks.iter().map(|t| t.id).collect();
    for task in &mut tasks {
        task.blocked_by.retain(|b| ids.contains(b) && *b != task.id);
    }
    let mut plan = Plan {
        placed: vec![],
        unplaced: vec![],
        moved: vec![],
    };
    // Where each placed task ends, for the tasks that wait for it.
    let mut ends: Vec<(Id, i64)> = Vec::new();
    let latest = |task: &Task<Id>| match task.due {
        Some(due) if due < today && overdue_later => None,
        due => due.map(|due| due.max(today)),
    };

    // Kept times first, in order, each only once the tasks it waits for
    // are pinned before it.
    let mut rest = Vec::new();
    for task in in_order(tasks, &mut plan) {
        let Some(at) = task.at else {
            rest.push(task);
            continue;
        };
        let pinned = earliest(&task, &ends, gap).is_some_and(|from| from.is_none_or(|f| f <= at))
            && task.before.is_none_or(|b| at + task.length <= b)
            && pin(&mut days, at, task.length, latest(&task));
        if pinned {
            ends.push((task.id, at + task.length));
            plan.placed.push((task.id, at));
        } else {
            plan.moved.push(task.id);
            rest.push(task);
        }
    }
    let kept = plan.placed.len();
    let free = days.clone();
    let rest = in_order(rest, &mut plan);
    for task in &rest {
        let Some(from) = earliest(task, &ends, gap) else {
            plan.unplaced.push((task.id, Unplaced::Blocked));
            continue;
        };
        match place(&mut days, task.length, latest(task), from, task.before, gap) {
            Ok(slot) => {
                ends.push((task.id, slot + task.length));
                plan.placed.push((task.id, slot));
            }
            Err(reason) => plan.unplaced.push((task.id, reason)),
        }
    }
    use_best_hours(&free, &rest, &ends[..kept], &mut plan.placed[kept..], gap);
    plan
}

/// Gives each day's best hours to the first long task `placed` on that day
/// that can have them, and fits the day's other tasks around it in their
/// order. No task changes day, and a day whose tasks don't all fit that way
/// stays as it was. `days` hold only what was there before `placed`, and
/// `kept` is where the tasks pinned to a time end.
fn use_best_hours<Id: Copy + Eq>(
    days: &[Day],
    tasks: &[Task<Id>],
    kept: &[(Id, i64)],
    placed: &mut [(Id, i64)],
    gap: i64,
) {
    for day in days {
        let Some((from, until)) = day.best else {
            continue;
        };
        let on_day: Vec<(usize, &Task<Id>)> = placed
            .iter()
            .enumerate()
            .filter(|(_, (_, at))| day.open <= *at && *at < day.end)
            .filter_map(|(i, (id, _))| Some((i, tasks.iter().find(|t| t.id == *id)?)))
            .collect();
        for &(index, task) in on_day.iter().filter(|(_, task)| task.long) {
            // A task longer than the best hours starts with them.
            let until = until.max(from + task.length);
            let at = placed[index].1;
            if from <= at && at + task.length <= until {
                break;
            }
            let mut ends = kept.to_vec();
            ends.extend(
                placed
                    .iter()
                    .enumerate()
                    .filter(|(i, _)| !on_day.iter().any(|(other, _)| other == i))
                    .filter_map(|(_, (id, at))| {
                        let length = tasks.iter().find(|t| t.id == *id)?.length;
                        Some((*id, at + length))
                    }),
            );
            let around: Vec<&Task<Id>> = on_day.iter().map(|(_, task)| *task).collect();
            if let Some(times) = arrange(day, &around, task, (from, until), ends, gap) {
                for ((index, _), at) in on_day.iter().zip(times) {
                    placed[*index].1 = at;
                }
                break;
            }
        }
    }
}

/// When each of `tasks` starts on `day` with `first` between `within`, or
/// None when one of them then has no room or starts before a task it waits
/// for ends. `ends` has the tasks already placed elsewhere.
fn arrange<Id: Copy + Eq>(
    day: &Day,
    tasks: &[&Task<Id>],
    first: &Task<Id>,
    within: (i64, i64),
    mut ends: Vec<(Id, i64)>,
    gap: i64,
) -> Option<Vec<i64>> {
    let from = day
        .cursor
        .max(within.0)
        .max(first.wakes.max(first.after).unwrap_or(i64::MIN));
    let until = day.end.min(within.1).min(first.before.unwrap_or(i64::MAX));
    let start = free_slot(from, until, &day.busy, gap, first.length)?;
    ends.push((first.id, start + first.length));
    let mut days = [day.clone()];
    // The gap before it is kept free too, for the tasks that end there.
    days[0].busy.push((start - gap, start + first.length));
    let mut times = Vec::with_capacity(tasks.len());
    for task in tasks {
        if task.id == first.id {
            times.push(start);
            continue;
        }
        let from = earliest(task, &ends, gap)?;
        let at = place(&mut days, task.length, None, from, task.before, gap).ok()?;
        ends.push((task.id, at + task.length));
        times.push(at);
    }
    let after_its_blockers = earliest(first, &ends, gap)?.is_none_or(|from| from <= start);
    after_its_blockers.then_some(times)
}

/// `tasks` reordered so each comes after the tasks it is blocked by,
/// otherwise in the order given. Tasks that wait for each other in a loop
/// are listed as unplaced in `plan` and left out.
fn in_order<Id: Copy + Eq + std::hash::Hash>(
    tasks: Vec<Task<Id>>,
    plan: &mut Plan<Id>,
) -> Vec<Task<Id>> {
    let mut open: HashSet<Id> = tasks.iter().map(|t| t.id).collect();
    let mut waiting: Vec<Option<Task<Id>>> = tasks.into_iter().map(Some).collect();
    let mut out = Vec::with_capacity(waiting.len());
    while !open.is_empty() {
        let ready = waiting.iter().position(|slot| {
            slot.as_ref()
                .is_some_and(|t| t.blocked_by.iter().all(|b| !open.contains(b)))
        });
        match ready.and_then(|index| waiting[index].take()) {
            Some(task) => {
                open.remove(&task.id);
                out.push(task);
            }
            None => {
                for task in waiting.iter_mut().filter_map(Option::take) {
                    plan.unplaced.push((task.id, Unplaced::Blocked));
                }
                open.clear();
            }
        }
    }
    out
}

/// The earliest `task` may start: after it wakes, after its blockers with
/// a time, and a gap after each of its blockers in this plan. None when one
/// of those blockers was not placed.
fn earliest<Id: Eq>(task: &Task<Id>, ends: &[(Id, i64)], gap: i64) -> Option<Option<i64>> {
    let mut from = task.wakes.max(task.after);
    for blocker in &task.blocked_by {
        let (_, end) = ends.iter().find(|(id, _)| id == blocker)?;
        from = from.max(Some(end + gap));
    }
    Some(from)
}

/// Marks `length` from `at` busy when that time is inside the open hours
/// of a day up to `latest` and free.
fn pin(days: &mut [Day], at: i64, length: i64, latest: Option<i64>) -> bool {
    let finish = at + length;
    let Some(day) = days
        .iter_mut()
        .find(|d| d.open <= at && finish <= d.end && latest.is_none_or(|last| d.date <= last))
    else {
        return false;
    };
    if day.busy.iter().any(|(s, e)| *s < finish && *e > at) {
        return false;
    }
    day.busy.push((at, finish));
    true
}

/// Takes the first free gap of `length` across the `days` up to `latest`,
/// from `earliest` on and ending by `before`, with `gap` kept after busy
/// time, and marks it busy.
fn place(
    days: &mut [Day],
    length: i64,
    latest: Option<i64>,
    earliest: Option<i64>,
    before: Option<i64>,
    gap: i64,
) -> Result<i64, Unplaced> {
    if days.is_empty() {
        return Err(Unplaced::NoWorkDays);
    }
    let allowed = |d: &Day| latest.is_none_or(|last| d.date <= last);
    let from = |d: &Day| earliest.map_or(d.cursor, |e| d.cursor.max(e));
    let until = |d: &Day| before.map_or(d.end, |b| d.end.min(b));
    let found = days.iter().enumerate().find_map(|(i, d)| {
        allowed(d)
            .then(|| free_slot(from(d), until(d), &d.busy, gap, length))
            .flatten()
            .map(|slot| (i, slot))
    });
    let Some((index, slot)) = found else {
        return Err(if !days.iter().any(|d| d.window >= length) {
            Unplaced::TooLong
        } else if !days.iter().all(allowed) {
            Unplaced::DueDate
        } else if before.is_some_and(|b| days.iter().any(|d| b < d.end)) {
            Unplaced::Blocks
        } else if days.iter().all(|d| d.open >= d.end) {
            Unplaced::HoursOver
        } else {
            Unplaced::NoRoom
        });
    };
    let day = &mut days[index];
    day.busy.push((slot, slot + length));
    // A task placed after its wake time or its blockers leaves the gaps
    // before it to the tasks that come next.
    if earliest.is_none_or(|e| e <= day.cursor) {
        day.cursor = slot + length + gap;
    }
    Ok(slot)
}

#[cfg(test)]
mod tests {
    use super::*;
    use Unplaced::*;

    // Minutes, with day `n` starting at n * 1440.
    const DAY: i64 = 1440;
    const GAP: i64 = 5;

    fn hm(day: i64, h: i64, m: i64) -> i64 {
        day * DAY + h * 60 + m
    }

    /// Day `n` working 09:00 to 17:00, with `busy` on it.
    fn day(n: i64, busy: &[(i64, i64)]) -> Day {
        hours(n, hm(n, 9, 0), hm(n, 17, 0), busy)
    }

    fn hours(n: i64, start: i64, end: i64, busy: &[(i64, i64)]) -> Day {
        Day {
            date: n,
            open: start,
            cursor: start,
            end,
            window: end - start,
            busy: busy.to_vec(),
            best: None,
        }
    }

    fn task(id: u32, length: i64) -> Task<u32> {
        Task::new(id, length)
    }

    fn input(days: Vec<Day>, tasks: Vec<Task<u32>>) -> Input<u32> {
        Input {
            today: 0,
            gap: GAP,
            days,
            tasks,
            horizon: None,
            overdue_later: false,
        }
    }

    struct Case {
        name: &'static str,
        input: Input<u32>,
        placed: Vec<(u32, i64)>,
        unplaced: Vec<(u32, Unplaced)>,
    }

    #[test]
    fn scenarios() {
        let chain = |id, length, blocked_by: Vec<u32>, priority| Task {
            blocked_by,
            priority,
            ..task(id, length)
        };
        let dated = |id, length, due, priority, position| Task {
            due: Some(due),
            priority,
            position,
            ..task(id, length)
        };
        let cases = vec![
            Case {
                name: "a full day sends tasks to the next one",
                input: input(
                    vec![day(0, &[(hm(0, 9, 0), hm(0, 17, 0))]), day(1, &[])],
                    vec![task(1, 30), task(2, 60)],
                ),
                placed: vec![(1, hm(1, 9, 0)), (2, hm(1, 9, 35))],
                unplaced: vec![],
            },
            Case {
                name: "a full range leaves the rest with no room",
                input: input(
                    vec![day(0, &[(hm(0, 9, 0), hm(0, 16, 0))])],
                    vec![task(1, 45), task(2, 30)],
                ),
                placed: vec![(1, hm(0, 16, 5))],
                unplaced: vec![(2, NoRoom)],
            },
            Case {
                // Highest priority last in the chain: the blockers still go first.
                name: "a blocker chain goes in order, a gap after each",
                input: input(
                    vec![day(0, &[])],
                    vec![
                        chain(3, 30, vec![2], 3),
                        chain(2, 30, vec![1], 2),
                        chain(1, 60, vec![], 0),
                    ],
                ),
                placed: vec![(1, hm(0, 9, 0)), (2, hm(0, 10, 5)), (3, hm(0, 10, 40))],
                unplaced: vec![],
            },
            Case {
                name: "a task waits for a blocker placed on a later day",
                input: input(
                    vec![day(0, &[(hm(0, 9, 0), hm(0, 16, 0))]), day(1, &[])],
                    vec![chain(2, 30, vec![1], 3), chain(1, 120, vec![], 0)],
                ),
                placed: vec![(1, hm(1, 9, 0)), (2, hm(1, 11, 5))],
                unplaced: vec![],
            },
            Case {
                name: "a blocker that fits nowhere leaves its tasks out",
                input: input(
                    vec![day(0, &[])],
                    vec![
                        chain(1, 600, vec![], 0),
                        chain(2, 30, vec![1], 0),
                        task(3, 30),
                    ],
                ),
                placed: vec![(3, hm(0, 9, 0))],
                unplaced: vec![(1, TooLong), (2, Blocked)],
            },
            Case {
                name: "tasks that wait for each other are left out",
                input: input(
                    vec![day(0, &[])],
                    vec![
                        chain(1, 30, vec![2], 0),
                        chain(2, 30, vec![1], 0),
                        task(3, 30),
                    ],
                ),
                placed: vec![(3, hm(0, 9, 0))],
                unplaced: vec![(1, Blocked), (2, Blocked)],
            },
            Case {
                name: "same priority: the dated task goes first and the undated one moves on",
                input: input(
                    vec![hours(0, hm(0, 9, 0), hm(0, 10, 5), &[]), day(1, &[])],
                    vec![task(1, 60), dated(2, 60, 1, 0, 5)],
                ),
                placed: vec![(2, hm(0, 9, 0)), (1, hm(1, 9, 0))],
                unplaced: vec![],
            },
            Case {
                name: "priority beats a due date, which then cannot be met",
                input: input(
                    vec![hours(0, hm(0, 9, 0), hm(0, 10, 5), &[]), day(1, &[])],
                    vec![
                        Task {
                            priority: 3,
                            ..task(1, 60)
                        },
                        dated(2, 60, 0, 0, 0),
                    ],
                ),
                placed: vec![(1, hm(0, 9, 0))],
                unplaced: vec![(2, DueDate)],
            },
            Case {
                name: "an overdue task only goes on today",
                input: input(
                    vec![day(0, &[(hm(0, 9, 0), hm(0, 17, 0))]), day(1, &[])],
                    vec![dated(1, 30, -3, 0, 0), dated(2, 30, 1, 0, 0)],
                ),
                placed: vec![(2, hm(1, 9, 0))],
                unplaced: vec![(1, DueDate)],
            },
            Case {
                // Replan over a week: days 1 and 2 are full.
                name: "with overdue_later, an overdue task lands on day 3, a task due tomorrow never later",
                input: Input {
                    overdue_later: true,
                    ..input(
                        vec![
                            day(0, &[(hm(0, 9, 0), hm(0, 17, 0))]),
                            day(1, &[(hm(1, 9, 0), hm(1, 17, 0))]),
                            day(2, &[]),
                        ],
                        vec![dated(1, 30, -3, 0, 0), dated(2, 30, 1, 0, 0)],
                    )
                },
                placed: vec![(1, hm(2, 9, 0))],
                unplaced: vec![(2, DueDate)],
            },
            Case {
                name: "an overdue task waits when today is not in the range",
                input: input(vec![day(1, &[]), day(2, &[])], vec![dated(1, 30, -3, 0, 0)]),
                placed: vec![],
                unplaced: vec![(1, DueDate)],
            },
            Case {
                name: "a task without its own length or an estimate takes the default",
                input: input(
                    vec![day(0, &[])],
                    vec![
                        task(1, length(None, None, 30)),
                        task(2, length(None, Some(45), 30)),
                    ],
                ),
                placed: vec![(1, hm(0, 9, 0)), (2, hm(0, 9, 35))],
                unplaced: vec![],
            },
            Case {
                // Friday is day 4, Monday day 7; the weekend is not a work day.
                name: "a weekend between work days is skipped, due dates on it included",
                input: Input {
                    today: 4,
                    ..input(
                        vec![day(4, &[(hm(4, 9, 0), hm(4, 17, 0))]), day(7, &[])],
                        vec![dated(1, 30, 5, 0, 0), task(2, 30)],
                    )
                },
                placed: vec![(2, hm(7, 9, 0))],
                unplaced: vec![(1, DueDate)],
            },
            Case {
                // Sydney, 3 and 4 October 2026: clocks go forward at 02:00 on
                // the 4th. In UTC minutes from 3 October, 09:00 to 17:00 is
                // -60 to 420 (AEST) on the 3rd and 1320 to 1800 (AEDT) on the
                // 4th: 23 hours apart.
                name: "a day after a clock change keeps its own work hours",
                input: input(
                    vec![hours(0, -60, 420, &[(-60, 420)]), hours(1, 1320, 1800, &[])],
                    vec![task(1, 480), dated(2, 30, 0, 0, 0)],
                ),
                placed: vec![(1, 1320)],
                unplaced: vec![(2, DueDate)],
            },
            Case {
                name: "a task longer than every work day is left out, the rest still placed",
                input: input(
                    vec![day(0, &[]), day(1, &[])],
                    vec![task(1, 600), task(2, 30)],
                ),
                placed: vec![(2, hm(0, 9, 0))],
                unplaced: vec![(1, TooLong)],
            },
            Case {
                name: "no work days in the range",
                input: input(vec![], vec![task(1, 30)]),
                placed: vec![],
                unplaced: vec![(1, NoWorkDays)],
            },
        ];
        for case in cases {
            let plan = schedule(case.input);
            assert_eq!(plan.placed, case.placed, "{}", case.name);
            assert_eq!(plan.unplaced, case.unplaced, "{}", case.name);
        }
    }

    #[test]
    fn best_hours_change_times_within_a_day_and_nothing_else() {
        let best = |n| Some((hm(n, 13, 0), hm(n, 15, 0)));
        // A small generator, so every run tries the same plans.
        let mut seed: i64 = 7;
        let mut pick = |n: i64| {
            seed = (seed * 48_271) % 2_147_483_647;
            seed % n
        };
        let mut used = 0;
        for round in 0..3_000 {
            let mut days: Vec<Day> = (0..3)
                .map(|n| {
                    let at = hm(n, 9 + pick(7), 0);
                    day(n, &[(at, at + 15 * (1 + pick(8)))])
                })
                .collect();
            let tasks: Vec<Task<u32>> = (1..=6)
                .map(|id| {
                    let length = 15 * (1 + pick(12));
                    Task {
                        priority: pick(3),
                        due: (pick(2) == 0).then(|| pick(3)),
                        wakes: (pick(5) == 0).then(|| hm(pick(3), 9 + pick(8), 0)),
                        before: (pick(6) == 0).then(|| hm(pick(3), 10 + pick(7), 0)),
                        blocked_by: if id > 1 && pick(3) == 0 {
                            vec![id - 1]
                        } else {
                            vec![]
                        },
                        at: (pick(6) == 0).then(|| hm(pick(3), 9 + pick(7), 0)),
                        long: length >= LONG_MINUTES,
                        ..task(id, length)
                    }
                })
                .collect();
            let plain = schedule(input(days.clone(), tasks.clone()));
            for (day, n) in days.iter_mut().zip(0..) {
                day.best = best(n);
            }
            let with = schedule(input(days.clone(), tasks.clone()));
            assert_eq!(with.unplaced, plain.unplaced, "round {round}");
            assert_eq!(with.moved, plain.moved, "round {round}");
            let of = |id: u32| tasks.iter().find(|t| t.id == id).unwrap();
            for ((id, at), (same, was)) in with.placed.iter().zip(&plain.placed) {
                assert_eq!((id, at / DAY), (same, was / DAY), "round {round}");
                let (task, end) = (of(*id), at + of(*id).length);
                let day = &days[(at / DAY) as usize];
                assert!(day.open <= *at && end <= day.end, "round {round}");
                assert!(day.busy.iter().all(|(s, e)| end <= *s || e <= at));
                assert!(task.wakes.is_none_or(|w| w <= *at), "round {round}");
                assert!(task.before.is_none_or(|b| end <= b), "round {round}");
                if task.at.is_some() && !plain.moved.contains(id) {
                    assert_eq!(at, was, "round {round}: a kept time moved");
                }
                for (other, start) in with.placed.iter().filter(|(other, _)| other != id) {
                    let clear = end <= *start || start + of(*other).length <= *at;
                    assert!(clear, "round {round}: {id} is over {other}");
                    if task.blocked_by.contains(other) {
                        assert!(start < at, "round {round}: {id} goes before {other}");
                    }
                }
            }
            used += usize::from(with.placed != plain.placed);
        }
        assert!(used > 300, "best hours changed {used} plans");
    }

    #[test]
    fn a_task_that_fits_no_day_says_whether_the_hours_are_over_or_full() {
        // Planned at 18:50: today's search starts past the work end.
        let evening = || {
            vec![Day {
                open: hm(0, 18, 45),
                cursor: hm(0, 18, 50),
                ..day(0, &[])
            }]
        };
        let reason = |days, length| schedule(input(days, vec![task(1, length)])).unplaced;
        assert_eq!(reason(evening(), 30), [(1, HoursOver)]);
        assert_eq!(
            reason(vec![day(0, &[(hm(0, 9, 0), hm(0, 17, 0))])], 30),
            [(1, NoRoom)]
        );
        assert_eq!(reason(evening(), 540), [(1, TooLong)]);
    }

    #[test]
    fn a_kept_time_is_pinned_while_free_and_moved_when_taken() {
        let kept = |id, at| Task {
            at: Some(at),
            ..task(id, 30)
        };
        let today = Day {
            open: hm(0, 10, 0),
            cursor: hm(0, 10, 5),
            ..day(0, &[(hm(0, 11, 0), hm(0, 12, 0))])
        };
        let plan = schedule(input(
            vec![today],
            vec![
                // One five-minute step before the cursor: still kept.
                kept(1, hm(0, 10, 0)),
                kept(2, hm(0, 9, 55)),
                kept(3, hm(0, 11, 30)),
                kept(4, hm(0, 16, 45)),
            ],
        ));
        assert_eq!(plan.moved, [2, 3, 4]);
        assert_eq!(
            plan.placed,
            [
                (1, hm(0, 10, 0)),
                (2, hm(0, 12, 5)),
                (3, hm(0, 12, 40)),
                (4, hm(0, 13, 15))
            ]
        );
    }
}
