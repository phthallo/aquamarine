// The icons an extension can name with `data-icon`. Extension HTML may not
// carry SVG, so the app draws the named icon into the element after
// cleaning; an unknown name draws nothing.
import { render } from "solid-js/web";
import type { Component } from "solid-js";
import {
  Archive, Check, Download, Ellipsis, Funnel, Pencil, Plus, RefreshCw, Search, Settings, Share2, Star, Trash2, Upload, X,
  type LucideProps
} from "lucide-solid";

export const EXTENSION_ICONS: Record<string, Component<LucideProps>> = {
  archive: Archive, check: Check, download: Download, more: Ellipsis, filter: Funnel, pencil: Pencil, plus: Plus, refresh: RefreshCw,
  search: Search, settings: Settings, share: Share2, star: Star, trash: Trash2, upload: Upload, x: X
};

export function drawIcons(root: HTMLElement) {
  root.querySelectorAll<HTMLElement>("[data-icon]").forEach((el) => {
    const name = el.dataset.icon || "";
    const Icon = Object.hasOwn(EXTENSION_ICONS, name) ? EXTENSION_ICONS[name] : undefined;
    if (!Icon || el.firstChild) return;
    const holder = document.createElement("span");
    const dispose = render(() => <Icon size={14} aria-hidden="true" />, holder);
    el.append(...holder.childNodes);
    dispose();
  });
}
