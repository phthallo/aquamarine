import { Repeat } from "lucide-solid";

// A routine's own emoji, or the Repeat icon at the surrounding text size.
export function RoutineIcon(props: { icon?: string | null | undefined }) {
  return <>{props.icon || <Repeat size="1em" aria-hidden="true" />}</>;
}
