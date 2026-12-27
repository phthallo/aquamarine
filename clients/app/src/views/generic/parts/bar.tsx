// A value drawn against the largest one. The number is written beside it.
export function Bar(props: { value: number; max: number }) {
  return <span class="gview-track" aria-hidden="true"><span class="gview-track-bar" style={{ width: `${(Math.max(0, props.value) / props.max) * 100}%` }} /></span>;
}
