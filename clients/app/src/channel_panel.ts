import { createSignal } from "solid-js";

// Whether the panel beside the icon column shows the list of channels. Where
// it doesn't, on a phone or with the sidebar closed, the screen lists them.
export const [channelPanel, setChannelPanel] = createSignal(false);
