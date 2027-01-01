import { createSignal, onCleanup, Show } from "solid-js";
import { lazy } from "../../lazy";
import { Button } from "~/ui/button";
import { boldText, einkOn, motionSettingOff, onDisplayChange, saveBoldText, saveEink, saveMotionOff } from "../../eink";
import { hapticsExist, hapticsOn, saveHaptics } from "~/ui/haptics";
import { useMedia } from "~/ui/responsive";
import { Row, SwitchRow } from "./row";
import { firmwareInkExists, firmwareInkOnly, firmwareInkWanted, saveFirmwareInk, saveFirmwareInkOnly } from "../../canvas/firmware_ink";
import { handwritingOn, saveHandwriting } from "../../ink/setting";
import { penCrosshairOn, savePenCrosshair } from "../../canvas/pen_crosshair";

const PenCheck = lazy(() => import("../../canvas/pen_check").then((m) => ({ default: m.PenCheck })));
// Taps on the hint that show Pen check on a device without the firmware's ink.
const UNLOCK_TAPS = 5;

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
  const [vibrate, setVibrate] = createSignal(hapticsOn());
  const [fastInk, setFastInk] = createSignal(firmwareInkWanted());
  const [taps, setTaps] = createSignal(0);
  const [checking, setChecking] = createSignal(false);
  const [crosshair, setCrosshair] = createSignal(penCrosshairOn());
  const [inkOnly, setInkOnly] = createSignal(firmwareInkOnly());
  return (
    <div class="group">
      <p class="group-hint" onClick={() => setTaps((n) => n + 1)}>Set per device.</p>
      <SwitchRow label="E-ink look" hint="Black and white, with larger buttons." checked={display.eink()} onChange={saveEink} />
      <SwitchRow
        label="Motion"
        hint={display.eink() ? "Off while the e-ink look is on." : systemStill() ? "Off while your system reduces motion." : null}
        checked={display.motion() && !display.eink() && !systemStill()}
        disabled={display.eink() || systemStill()}
        onChange={(on) => saveMotionOff(!on)}
      />
      <Show when={(display.eink(), hapticsExist())}>
        <SwitchRow label="Vibrate when picking things up" checked={vibrate()} onChange={(on) => { saveHaptics(on); setVibrate(on); }} />
      </Show>
      <SwitchRow label="Bold text" checked={display.bold()} onChange={saveBoldText} />
      <SwitchRow label="Handwriting" checked={handwritingOn()} onChange={saveHandwriting}
        title="Write with a pen on notes in read mode and on a task's notes." />
      <Show when={firmwareInkExists()}>
        <SwitchRow label="Fast pen ink" hint="The Supernote's own pen drawing shows the line as you write, before the app draws it." checked={fastInk()} onChange={(on) => { saveFirmwareInk(on); setFastInk(on); }} />
      </Show>
      <Show when={firmwareInkExists() || taps() >= UNLOCK_TAPS}>
        <Row label="Pen check" hint="Shows where the app sees the pen.">
          <Button size="sm" variant="outline" onClick={() => setChecking(true)}>Open</Button>
        </Row>
        <SwitchRow label="Pen crosshair on canvases" hint="Lines through the point where the app sees the pen, and what became of each press." checked={crosshair()} onChange={(on) => { savePenCrosshair(on); setCrosshair(on); }} />
        <Show when={firmwareInkExists() && fastInk()}>
          <SwitchRow label="Supernote ink only while writing" hint="The app adds your strokes once the pen rests, so the screen redraws less while you write." checked={inkOnly()} onChange={(on) => { saveFirmwareInkOnly(on); setInkOnly(on); }} />
        </Show>
      </Show>
      <Show when={checking()}><PenCheck onClose={() => setChecking(false)} /></Show>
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
