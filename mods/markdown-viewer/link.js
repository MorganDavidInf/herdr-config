// Cmd-click on a Markdown path in a terminal: show it in the side panel's File view (main.js) when
// the layout has one (main-custom); otherwise in this tab's viewer pane, splitting one off the first time.

import { panes, run, setShared, layout } from "herdr";

export const OPEN_REQUEST_KEY = "markdown-viewer.openRequest";
export const PANEL_STACK_ID = "panel-body", PANEL_FILE_VIEW_ID = "file";

function layoutHasPanelFileView(node) {
  if (!node) return false;
  if (node.id === PANEL_STACK_ID) return (node.children ?? []).some((child) => child.id === PANEL_FILE_VIEW_ID);
  return (node.children ?? []).some(layoutHasPanelFileView);
}

export async function handleLink({ link, source }) {
  // Remote terminals have no local path to read.
  if (link.kind !== "file" || !link.path || source.machine) return "pass";
  if (layoutHasPanelFileView(layout())) {
    setShared(OPEN_REQUEST_KEY, { panel: true, file: link.path, at: Date.now() });
    run("layout.select", { stack: PANEL_STACK_ID, child: PANEL_FILE_VIEW_ID });
    run("layout.show", { id: "panel" });
    return "handled";
  }
  const viewerInTab = panes().find((p) => p.mod === "markdown-viewer" && p.tab === source.tab);
  if (viewerInTab) {
    setShared(OPEN_REQUEST_KEY, { tab: source.tab, file: link.path, at: Date.now() });
    return "handled";
  }
  run("pane.split", {
    ...(source.pane ? { pane: source.pane } : {}),
    direction: "right",
    mod: "markdown-viewer",
    // `tab` lets later clicks find this copy: a mod can't learn its own pane id.
    props: { file: link.path, tab: source.tab },
  });
  return "handled";
}
