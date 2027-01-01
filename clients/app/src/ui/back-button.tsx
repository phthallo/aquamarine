import { ArrowLeft } from "lucide-solid"

import { IconButton, type IconButtonProps } from "~/ui/icon-button"
import { NARROW, useMedia } from "~/ui/responsive"

// Leads from a part of a screen to what it opened from. Its tooltip may name
// that place; its name is always "Back".
export const BackButton = (props: Omit<IconButtonProps, "label" | "size" | "children">) => {
  const narrow = useMedia(NARROW)
  return <IconButton label="Back" size={narrow() ? "touch" : "md"} {...props}><ArrowLeft size={16} aria-hidden="true" /></IconButton>
}
