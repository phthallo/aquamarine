export function properties(source: string): Record<string, string>;
export function withoutFrontmatter(source: string): string;
export function setProperties(source: string, patch: Record<string, string | string[] | null | undefined>): string;
export function render(source: string, options?: { exists?: (title: string) => boolean }): string;
export function linkTargets(source: string): Set<string>;
export function wordCount(source: string): number;
export function outline(source: string): { level: number; text: string }[];
