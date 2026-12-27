import type { Layout, ViewField } from "./types";

export const VIEW_GROUP_LIMIT: number;
export const VIEW_NONE: "";

export interface ViewGroup<T> { key: string; label: string; items: T[]; other: boolean }

export function viewField(key: string, prop: unknown): ViewField | null;
export function fieldsOf(schema: unknown): ViewField[];
export function groupItems<T>(items: T[], field: ViewField, get: (item: T, id: string) => unknown, options?: { noneLabel?: string; keepEmpty?: boolean }): ViewGroup<T>[];
export function cleanLayout(raw: unknown, fields?: ViewField[]): Layout | null;
export function valueText(field: ViewField, value: unknown): string;
