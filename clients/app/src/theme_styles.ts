// The CSS that style presets add on top of their colour tokens. Each loads
// after the token overrides and before the custom CSS. Under Keys a preset
// supplies colours, and only TUI and Retro also bring a typeface; shapes,
// borders, shadows and region colours come from the design system for all.

export const TUI_CSS = `
:root[data-font] { --font: var(--font-mono); }
::selection { background: var(--accent); color: var(--accent-ink); }
`;

export const RETRO_CSS = `
:root { --font-sans: Tahoma, "MS Sans Serif", "Microsoft Sans Serif", Geneva, sans-serif; }
`;
