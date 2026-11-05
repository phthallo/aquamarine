import { FRONT, BACK } from "../logo";

export function Logo(props: { size?: number }) {
  const size = () => props.size ?? 20;
  return (
    <svg class="logo" viewBox="0 0 512 512" width={size()} height={size()} aria-hidden="true">
      <rect class="logo-tile" width="512" height="512" rx="112" />
      <path class="logo-wave" d={FRONT} />
      <path class="logo-wave back" d={BACK} />
    </svg>
  );
}
