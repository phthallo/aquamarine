import type { Component } from "solid-js";
import { Calendar, ChartBar, Columns3, GanttChart, LayoutGrid, LayoutTemplate, Table2, type LucideProps } from "lucide-solid";
import type { ViewKind } from "./types";

export const KIND_ICONS: Record<ViewKind, Component<LucideProps>> = { table: Table2, board: Columns3, gallery: LayoutGrid, timeline: GanttChart, calendar: Calendar, chart: ChartBar, custom: LayoutTemplate };
