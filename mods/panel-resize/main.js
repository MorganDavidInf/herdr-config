// Keyboard resize for the side panel (keys.json: panel-resize.grow / panel-resize.shrink).
// Dragging its divider cancels when the pointer crosses a terminal (Herdr 0.1.21).
// Lives in a 0px block inside the panel, so it only listens while the panel shows.

import { View, div } from "gpui-kit";
import { layout, nextCommand, run } from "herdr";

const PANEL_ID = "panel";
const STEP_PX = 80;

function findLayoutNodeById(node, id) {
  if (!node || typeof node !== "object") return null;
  if (node.id === id) return node;
  for (const child of node.children ?? []) {
    const found = findLayoutNodeById(child, id);
    if (found) return found;
  }
  return null;
}

function resizePanelBy(deltaPx) {
  const panel = findLayoutNodeById(layout(), PANEL_ID);
  if (!panel?.size?.px) return;
  const min = panel.min ?? 0, max = panel.max ?? Infinity;
  const current = Math.min(Math.max(panel.size.px, min), max);
  run("layout.resize", { id: PANEL_ID, px: Math.min(Math.max(current + deltaPx, min), max) });
}

export default class PanelResize extends View {
  init(_props, cx) {
    cx.spawn(async () => {
      for (;;) {
        const command = await nextCommand();
        if (command === "grow") resizePanelBy(STEP_PX);
        if (command === "shrink") resizePanelBy(-STEP_PX);
      }
    });
  }

  render() {
    return div();
  }
}
