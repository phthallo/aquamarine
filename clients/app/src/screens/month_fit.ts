// How the Calendar widget draws a month in the room its tile leaves, so the
// month always fits the tile and only the list of coming items scrolls.

import { textScale } from "../text_size";

interface MonthRoom {
  // The room under the month's name, in pixels. 0 × 0 before it is measured.
  width: number;
  height: number;
  // The weeks the month spans, and the coming items there are to list.
  weeks: number;
  items: number;
  // A full tile names the items in each day when its rows are tall enough.
  full: boolean;
  touch: boolean;
  // The line height of an item's name in a day.
  line: number;
}

export interface MonthLayout {
  // The month, today's week as one row, or today's week as a column of days.
  shape: "month" | "week" | "strip";
  // The height of a week row, and of the number in it.
  row: number;
  number: number;
  gap: number;
  weekdays: boolean;
  dots: boolean;
  small: boolean;
  agenda: "none" | "under" | "beside";
  // The lines of items a day has room for. 0 draws dots instead.
  lines: number;
}

// The smallest week row that can be read, and the smallest with a dot too.
const LEAST_ROW = 16;
const DOT_ROW = 22;
const NUMBER = 24;
const WEEKDAYS = 18;
// A row of the list: --row-widget, or a touch target (widgets.css).
const AGENDA_ROW = 32;
const TOUCH_ROW = 44;
const AGENDA_GAP = 8;
// From this width the coming items fit beside a short month. styles/later/pane_widgets.css
// gives the month the same share.
const BESIDE_WIDTH = 390;
const BESIDE_HEIGHT = 300;
const BESIDE_SHARE = 0.56;
// A full tile's weekday row, a day's number and padding, and the gap between
// the names in a day.
const FULL_WEEKDAYS = 25;
const FULL_DAY = 33;
const FULL_GAP = 1;

// `scale` is how much larger than usual the text is (text_size.ts): the month is
// laid out in a room that much smaller, then drawn that much larger.
export function monthLayout({ scale = 1, ...room }: MonthRoom & { scale?: number }): MonthLayout {
  const layout = fitMonth({ ...room, width: room.width / scale, height: room.height / scale, line: room.line / scale });
  return { ...layout, row: Math.floor(layout.row * scale), number: Math.floor(layout.number * scale) };
}

function fitMonth({ width, height, weeks, items, full, touch, line }: MonthRoom): MonthLayout {
  if (!width || !height) return { shape: "month", row: 40, number: NUMBER, gap: 2, weekdays: true, dots: true, small: false, agenda: "none", lines: full ? 4 : 0 };
  if (full) {
    const row = Math.floor((height - FULL_WEEKDAYS - (weeks - 1)) / weeks);
    const lines = Math.floor((row - FULL_DAY) / (line + FULL_GAP));
    if (lines > 0) return { shape: "month", row, number: NUMBER, gap: 1, weekdays: true, dots: false, small: false, agenda: "none", lines };
  }
  const beside = items > 0 && width >= BESIDE_WIDTH && height < BESIDE_HEIGHT;
  const column = (beside ? width * BESIDE_SHARE : width) / 7;
  const small = column < 24;
  const agenda = beside ? "beside" : "none";
  if (column < 18) return { shape: "strip", row: Math.floor(height / 7), number: NUMBER, gap: 2, weekdays: true, dots: true, small, agenda: "none", lines: 0 };

  const agendaRow = touch ? TOUCH_ROW : AGENDA_ROW;
  const rowIn = (room: number, gap: number, weekdays: boolean) => Math.floor((room - (weekdays ? WEEKDAYS : 0) - gap * (weeks - 1)) / weeks);
  const gap = !small && rowIn(height, 2, true) >= DOT_ROW ? 2 : 0;
  const weekdays = rowIn(height, gap, true) >= LEAST_ROW;
  const most = rowIn(height, gap, weekdays);
  if (most < LEAST_ROW) {
    const list = !beside && items > 0 && height >= 48 + AGENDA_GAP + agendaRow;
    return { shape: "week", row: Math.min(48, height), number: Math.min(NUMBER, height), gap: 2, weekdays: height >= 40, dots: height >= 48, small, agenda: list ? "under" : agenda, lines: 0 };
  }
  // Rows as tall as a day is wide, within limits, then the list under them.
  // Rows take what the list leaves, up to a height that keeps weeks together.
  const usual = Math.min(touch ? TOUCH_ROW : 40, Math.max(NUMBER, Math.floor(column)));
  const tallest = Math.min(56, Math.max(usual, Math.floor(column * 1.5)));
  const under = !beside && items > 0 && height - (weekdays ? WEEKDAYS : 0) - (usual + gap) * weeks - AGENDA_GAP >= agendaRow;
  const row = under
    ? Math.max(usual, Math.min(tallest, rowIn(height - AGENDA_GAP - items * agendaRow, gap, weekdays)))
    : Math.min(tallest, most);
  const dots = row >= DOT_ROW;
  return { shape: "month", row, number: Math.min(NUMBER, dots ? row - 6 : row), gap, weekdays, dots, small, agenda: under ? "under" : agenda, lines: 0 };
}

// Whether a month of cards (the Calendar of the Task list and Saved view
// widgets) can be read in a widget's box: a day wide enough for a title, and
// tall enough for its number and one card. A smaller tile lists the days.
export function fitsMonthOfCards(box: { width: number; height: number }) {
  return !box.height || (box.width >= 560 * textScale() && box.height >= 330 * textScale());
}
