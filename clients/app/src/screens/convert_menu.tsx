import type { ConvertMode, RecordKind } from "../convert";
import { convertActions } from "../actions/convert";
import { ActionMenuItems } from "../actions/menu";

export function ConvertItems(props: { from: RecordKind; convert: boolean; onPick: (to: RecordKind, mode: ConvertMode) => void }) {
  return <ActionMenuItems entries={() => convertActions(props.from, props.convert, props.onPick)} />;
}
