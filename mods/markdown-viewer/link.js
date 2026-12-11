// Cmd-click on a Markdown path in a terminal: show it in this tab's viewer pane
// (main.js), splitting one off to the right the first time.

import { panes, run, setShared } from "herdr";

export const OPEN_REQUEST_KEY = "markdown-viewer.openRequest";

export async function handleLink({ link, source }) {
  // Remote terminals have no local path to read.
  if (link.kind !== "file" || !link.path || source.machine) return "pass";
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
