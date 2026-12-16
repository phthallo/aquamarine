import { createSignal, onCleanup, Show } from "solid-js";
import { boldText, einkOn, motionSettingOff, onDisplayChange, saveBoldText, saveEink, saveMotionOff } from "../../eink";
import { useMedia } from "~/ui/responsive";
import { SwitchRow } from "./row";

// eink.ts has no signals; this reads its settings again after each change.
export function useDisplay() {
  const [version, setVersion] = createSignal(0);
  onCleanup(onDisplayChange(() => setVersion((n) => n + 1)));
  return {
    eink: () => (version(), einkOn()),
    motion: () => (version(), !motionSettingOff()),
    bold: () => (version(), boldText())
  };
}

// The Appearance › E-ink display subpage.
export function EinkDisplay() {
  const display = useDisplay();
  const systemStill = useMedia("(prefers-reduced-motion: reduce)");
  return (
    <div class="group">
      <p class="group-hint">Set per device.</p>
      <SwitchRow label="E-ink look" hint="Black and white, with larger buttons." checked={display.eink()} onChange={saveEink} />
      <SwitchRow
        label="Motion"
        hint={systemStill() ? "Off while your system reduces motion." : null}
        checked={display.motion() && !systemStill()}
        disabled={systemStill()}
        onChange={(on) => saveMotionOff(!on)}
      />
      <SwitchRow label="Bold text" checked={display.bold()} onChange={saveBoldText} />
    </div>
  );
}

// Under the theme picker while this device shows the e-ink look.
export function EinkThemeNote() {
  const display = useDisplay();
  return (
    <Show when={display.eink()}>
      <p class="group-hint">The e-ink look is on here. Other devices use this theme.</p>
    </Show>
  );
}
