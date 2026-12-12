// The icons an extension can name with `data-icon`. Extension HTML may not
// carry SVG, so the app draws the named icon into the element after
// cleaning; an unknown name draws nothing.
import { render } from "solid-js/web";
import type { Component } from "solid-js";
import {
  Archive, BookOpen, Briefcase, Calendar, Check, ChefHat, Download, Ellipsis, FileText, Film, Folder, Funnel, Gift, Heart, House,
  MapPin, Music, Pencil, Plus, RefreshCw, Search, Settings, Share2, SquareCheckBig, Star, Tag, Trash2, Upload, User, Users, Utensils, X,
  type LucideProps
} from "lucide-solid";

export const EXTENSION_ICONS: Record<string, Component<LucideProps>> = {
  archive: Archive, book: BookOpen, briefcase: Briefcase, calendar: Calendar, check: Check, "check-square": SquareCheckBig,
  "chef-hat": ChefHat, download: Download, file: FileText, film: Film, folder: Folder, filter: Funnel, gift: Gift, heart: Heart,
  home: House, "map-pin": MapPin, more: Ellipsis, music: Music, pencil: Pencil, plus: Plus, refresh: RefreshCw, search: Search,
  settings: Settings, share: Share2, star: Star, tag: Tag, trash: Trash2, upload: Upload, user: User, users: Users,
  utensils: Utensils, x: X
};

// A named icon as a DOM element, or null for an unknown name.
export function iconElement(name: string | null, size = 14): HTMLElement | null {
  const Icon = name && Object.hasOwn(EXTENSION_ICONS, name) ? EXTENSION_ICONS[name] : undefined;
  if (!Icon) return null;
  const holder = document.createElement("span");
  const dispose = render(() => <Icon size={size} aria-hidden="true" />, holder);
  const el = document.createElement("span");
  el.className = "ref-icon";
  el.append(...holder.childNodes);
  dispose();
  return el;
}

// A reference pill's text: the record's icon and name when its claim has an
// icon, else the label as saved, prefix and all. Null shows that the record
// cannot be read (deleted, or its extension is off): the saved label stays,
// muted, since the note's own text already holds it.
export function fillPill(el: HTMLElement, pill: { text: string; icon: string | null } | null, saved: string) {
  el.classList.toggle("missing", pill == null);
  el.title = pill == null ? `${saved} cannot be read right now` : "";
  const icon = pill && iconElement(pill.icon);
  if (icon) el.replaceChildren(icon, pill!.text);
  else el.textContent = pill?.text ?? saved;
}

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
