import { Show, type JSX } from "solid-js"
import { MapPin } from "lucide-solid"

import { Button } from "~/ui/button"

// Loaded with the first place shown, as the app starts with Today's rows.

// A number that names a room and no house.
const ROOM = /\b(?:room|rm|hall|lab|level|floor|gate|table|studio|stage|building|bldg|block|unit|suite|office|desk)\.?\s*\d+\p{L}?(?![\p{L}\d])/giu
// "14 Alder Street", "221b Baker St", "1200 Broadway", but not "10 minutes drive".
const NUMBER_FIRST = /(?:^|[\s,/(])\d+\p{L}?(?:[-–/]\d+\p{L}?)?,?\s+(?!(?:min|hour|hr|km|met|mile|am\b|pm\b))(?:broadway|(?:[\p{L}\p{M}\d'’.-]+\s+){1,4}(?:street|st|road|rd|avenue|ave|lane|ln|drive|dr|close|court|ct|crescent|cres|place|pl|square|sq|terrace|tce|parade|pde|highway|hwy|boulevard|blvd|way|grove|gardens|mews|quay|row|hill|circuit|cct|esplanade|parkway|pkwy|broadway))(?![\p{L}\d])/iu
// "12 rue de Rivoli", "Via Roma 5", "Calle Mayor, 3".
const NAMED_FIRST = /(?:^|[\s,/(])(?:\d+\p{L}?(?:\s(?:bis|ter))?,?\s+(?:rue|avenue|boulevard|place|quai|allée|chemin|impasse|route|cours)\s+\p{L}|(?:via|viale|piazza|corso|calle|avenida|av\.|paseo|plaza|carrer|rua|praça|ul\.|ulica)\s+[^\d,]{2,40},?\s*\d)/iu
// "Hauptstraße 12", "Berliner Platz 3", "Prinsengracht 263".
const NUMBER_LAST = /(?:^|[\s,/(])(?:\p{L}[\p{L}-]*(?:stra(?:ß|ss)e|str\.|gasse|weg|platz|allee|damm|ufer|straat|laan|plein|gracht|gatan|gata|vägen|gade|vej|katu)|\p{L}[\p{L}-]*\s(?:stra(?:ß|ss)e|str\.|platz|allee|weg|damm|ufer))\s+\d/iu

// Whether the place is a street address, which a map finds, and not a room, a
// name such as "Zoom" or a web address.
export function isStreet(place: string) {
  if (place.length > 300 || place.includes("://")) return false
  const text = place.replace(ROOM, " ")
  return [NUMBER_FIRST, NAMED_FIRST, NUMBER_LAST].some((r) => r.test(text))
}

// The place is somebody's text: it goes only into the search, encoded.
const mapUrl = (place: string) => `https://www.openstreetmap.org/search?${new URLSearchParams({ query: place.replace(/\s+/g, " ").trim() })}`

// A street address as a link to the map in a new tab, or `label` where the
// address already shows. Any other place is `plain`, if given.
export function MapLink(props: { place: string; label?: string; plain?: JSX.Element }) {
  return (
    <Show when={isStreet(props.place)} fallback={props.plain}>
      <Button as="a" variant="link" size="sm" tone="quiet" class="min-h-6 max-w-full gap-1 underline" href={mapUrl(props.place)} target="_blank" rel="noopener noreferrer">
        <MapPin aria-hidden="true" /><span class="truncate">{props.label ?? props.place}</span>
      </Button>
    </Show>
  )
}
