// Markdown viewer: renders a file, follows it on disk, and edits it (Edit, ⌘S saves). Two homes:
// - the side panel's File view (main-custom layout), props { panel: true }: one per window, with its own
//   header; link.js sends Cmd-clicked Markdown paths here.
// - a pane, props { file, tab }: split off by link.js in layouts without that panel view.

import { View, div } from "gpui-kit";
import { v_flex, h_flex, TextView, Editor, EditorState } from "gpui-base";
import { props, shared, setShared, theme, settings, exec, readTextFile, writeTextFile, watchFolder, checking } from "herdr";
import { OPEN_REQUEST_KEY } from "./link.js";

// The panel copy may start because of the request it should show: accept one this recent.
const PANEL_REQUEST_FRESH_FOR_MS = 30000;
const PANEL_FILE_STORAGE_KEY = "panelFile";
const isInSidePanel = () => props()?.panel === true;

// Shared with the pane header (pane-custom), which titles this pane with the file.
// Keyed by tab: a mod can't learn its own pane id, and link.js keeps one viewer per tab.
const STATE_BY_TAB_KEY = "markdown-viewer.stateByTab"; // tab -> { file, editing, dirty }

const directoryOf = (path) => path.slice(0, path.lastIndexOf("/")) || "/";
const fileNameOf = (path) => path.slice(path.lastIndexOf("/") + 1);

// A link inside the document: a local .md path (relative to the document) opens here.
function resolveLocalMarkdownLink(url, fromFile) {
  if (/^[a-z][a-z0-9+.-]*:/i.test(url) && !url.startsWith("file:")) return null;
  const path = decodeURIComponent(url.replace(/^file:\/\//, "").replace(/#.*$/, ""));
  if (!/\.(md|markdown|mdx)$/i.test(path)) return null;
  const parts = (path.startsWith("/") ? path : `${directoryOf(fromFile)}/${path}`).split("/");
  const resolved = [];
  for (const part of parts) {
    if (part === "..") resolved.pop();
    else if (part !== "." && part !== "") resolved.push(part);
  }
  return `/${resolved.join("/")}`;
}

export default class MarkdownViewer extends View {
  init(_props, cx) {
    this.file = props()?.file ?? (isInSidePanel() ? localStorage.getItem(PANEL_FILE_STORAGE_KEY) : null) ?? null;
    this.text = null; // what's on disk, as last read or saved
    this.error = "";
    this.editor = null; // EditorState while editing
    this.dirty = false;
    this.changedOnDisk = false;
    this.pendingFile = null; // asked for while there were unsaved edits
    // Shared state persists across restarts: skip requests from before this ran.
    this.handledOpenRequestAt = isInSidePanel() ? Date.now() - PANEL_REQUEST_FRESH_FOR_MS : shared(OPEN_REQUEST_KEY)?.at ?? 0;
    this.publishedState = "";
    this.handle = cx.focus_handle();
    this.load(cx);
  }

  async close() {
    this.watch?.cancel();
    this.editor?.release();
  }

  load(cx) {
    const file = this.file;
    this.watch?.cancel();
    if (!file) return;
    cx.spawn(async (cx) => {
      const text = await readTextFile(file).catch(() => null);
      if (file !== this.file) return;
      this.text = text;
      this.error = text === null ? `Can't read ${file}` : "";
      this.changedOnDisk = false;
      cx.notify();
      if (!checking()) this.followFileOnDisk(file, cx);
    });
  }

  // Tells the pane header what to show. Deferred out of render; only on a change.
  publishStateForPaneHeader(cx) {
    const tab = props()?.tab;
    if (!tab || checking()) return;
    const state = { file: this.file, editing: Boolean(this.editor), dirty: this.dirty };
    const serialized = JSON.stringify(state);
    if (serialized === this.publishedState) return;
    this.publishedState = serialized;
    cx.spawn(async () => setShared(STATE_BY_TAB_KEY, { ...(shared(STATE_BY_TAB_KEY) ?? {}), [tab]: state }));
  }

  followFileOnDisk(file, cx) {
    cx.spawn(async (cx) => {
      while (file === this.file) {
        this.watch = watchFolder(directoryOf(file));
        const changed = await this.watch;
        if (file !== this.file || changed.length === 0) return; // switched file, or cancelled
        if (!changed.some((p) => p === file || p === directoryOf(file))) continue;
        const text = await readTextFile(file).catch(() => null);
        if (file !== this.file || text === this.text) continue;
        if (this.dirty) this.changedOnDisk = true;
        else {
          this.text = text;
          this.editor?.set_value(text ?? "");
        }
        cx.notify();
      }
    });
  }

  open(file, cx) {
    if (file === this.file) return;
    if (this.dirty) {
      this.pendingFile = file;
      return cx.notify();
    }
    this.stopEditing();
    this.file = file;
    if (isInSidePanel()) localStorage.setItem(PANEL_FILE_STORAGE_KEY, file);
    this.text = null;
    this.pendingFile = null;
    this.load(cx);
    cx.notify();
  }

  // link.js asks the viewer in its tab to show another file.
  openFileRequestedByLinkClick(cx) {
    const request = shared(OPEN_REQUEST_KEY);
    if (!request || request.at <= this.handledOpenRequestAt) return;
    this.handledOpenRequestAt = request.at;
    const forThisCopy = isInSidePanel() ? request.panel === true : request.tab === props()?.tab;
    if (!forThisCopy) return;
    cx.spawn(async (cx) => this.open(request.file, cx));
  }

  openInZed(cx) {
    const file = this.file;
    cx.spawn(async (cx) => {
      const result = await exec("zed", ["-e", file]).catch((e) => ({ code: -1, stderr: String(e) }));
      this.error = result.code === 0 ? "" : `Couldn't open Zed: ${(result.stderr || "").trim()}`;
      cx.notify();
    });
  }

  finishEditing(cx) {
    this.stopEditing();
    cx.notify();
  }

  startEditing(cx) {
    const t = theme();
    this.editor = EditorState.new({
      language: "markdown",
      value: this.text ?? "",
      soft_wrap: true,
      line_numbers: false,
      font_family: settings().font_family,
      syntax: { heading: t.ansi4, strong: t.foreground, code: t.ansi2, quote: t.dim, list: t.ansi5, link: t.ansi6 },
    });
    this.editor.on("change", (_e, cx) => {
      this.dirty = this.editor.value() !== this.text;
      cx.notify();
    });
    this.editor.focus();
    cx.notify();
  }

  stopEditing() {
    this.editor?.release();
    this.editor = null;
    this.dirty = false;
    this.changedOnDisk = false;
  }

  save(cx) {
    if (!this.editor || !this.dirty) return;
    const file = this.file;
    const next = this.editor.value();
    cx.spawn(async (cx) => {
      try {
        // Refuses when the file changed since it was read: no silent overwrite.
        await writeTextFile(file, next, this.text);
        this.text = next;
        this.dirty = false;
        this.error = "";
      } catch {
        this.error = "The file changed on disk since it was opened. Discard to load it, or copy your edits out first.";
      }
      cx.notify();
      if (!this.dirty && this.pendingFile) this.open(this.pendingFile, cx);
    });
  }

  discard(cx) {
    const pending = this.pendingFile;
    this.stopEditing();
    this.error = "";
    if (pending) {
      this.pendingFile = null;
      return this.open(pending, cx);
    }
    this.load(cx);
  }

  key(e, cx) {
    if (e.keystroke === "cmd-s" || e.keystroke === "ctrl-s") {
      this.save(cx);
      cx.stop_propagation();
    }
  }

  // Edit; while editing, Discard + Save (unsaved) or Done.
  getActionButtons(t) {
    const button = (id, label, onClick, primary = false) => div()
      .id(id)
      .flex_none()
      .px(8)
      .h(22)
      .flex()
      .items_center()
      .rounded(5)
      .cursor_pointer()
      .text_size(12)
      .border(1)
      .border_color(t.border)
      .when(primary, (el) => el.bg(t.solid).text_color(t.solid_foreground))
      .when(!primary, (el) => el.bg(t.raised).text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)))
      .on_click((_e, cx) => onClick(cx))
      .child(label);
    const buttons = [];
    if (this.file) buttons.push(button("md-open-in-zed", "Open in Zed ↗", (cx) => this.openInZed(cx)));
    if (!this.editor && this.text !== null) buttons.push(button("md-edit", "Edit", (cx) => this.startEditing(cx)));
    if (this.editor && this.dirty) buttons.push(button("md-discard", "Discard", (cx) => this.discard(cx)), button("md-save", "Save ⌘S", (cx) => this.save(cx), true));
    if (this.editor && !this.dirty) buttons.push(button("md-done", "Done", (cx) => this.finishEditing(cx)));
    return buttons;
  }

  // In a pane the header shows the file (pane-custom), so the buttons float top right of the document.
  renderFloatingButtons(t) {
    return h_flex().absolute().top(8).right(12).gap(6).children(this.getActionButtons(t));
  }

  // The side panel has no pane header: the file name (full path on hover) and the buttons.
  renderPanelHeader(t) {
    return h_flex().flex_none().h(42).px(14).gap(8).items_center().border_b(1).border_color(t.border)
      .child(div().id("md-panel-file").flex_1().min_w(0).truncate().font_semibold()
        .when(Boolean(this.file), (el) => el.tooltip(this.file))
        .child(this.file ? fileNameOf(this.file) + (this.dirty ? " •" : "") : "File"))
      .children(this.getActionButtons(t));
  }

  renderNotice(t) {
    const notices = [
      this.error,
      this.pendingFile ? `Unsaved edits: save or discard to open ${fileNameOf(this.pendingFile)}.` : "",
      this.changedOnDisk ? "The file changed on disk while you were editing." : "",
    ].filter(Boolean);
    return v_flex().flex_none().children(notices.map((n, i) => div().id(`md-notice-${i}`).px(12).py(6).text_size(12).text_color(t.blocked).border_b(1).border_color(t.border).child(n)));
  }

  renderBody(t) {
    if (this.editor) {
      const font = settings();
      return Editor.new(this.editor).font_family(font.font_family).text_size(font.font_size).flex_1().min_h(0);
    }
    if (!this.file) return div().p(14).text_color(t.dim).child("Cmd-click a Markdown path in a terminal to open it here.");
    if (this.text === null) return div().p(12).text_color(t.dim).child(this.error ? "" : "Loading…");
    return div()
      .flex_1()
      .min_h(0)
      .px(16)
      .py(12)
      .child(
        TextView.markdown(`md-${this.file}`, this.text)
          .selectable(true)
          .scrollable(true)
          .on_link_click((url, cx) => {
            const local = resolveLocalMarkdownLink(url, this.file);
            if (local) this.open(local, cx);
            else exec("open", [url]).catch(() => {});
          }),
      );
  }

  render(cx) {
    this.openFileRequestedByLinkClick(cx);
    this.publishStateForPaneHeader(cx);
    const t = theme();
    return v_flex()
      .id("markdown-viewer")
      .track_focus(this.handle)
      .on_key_down((e, cx) => this.key(e, cx))
      .size_full()
      .min_h(0)
      .bg(t.background)
      .text_color(t.foreground)
      .text_size(13)
      .when(isInSidePanel(), (el) => el.rounded(10).border_1().border_color(t.border).overflow_hidden().child(this.renderPanelHeader(t)))
      .child(this.renderNotice(t))
      .child(div().relative().flex_1().min_h(0).flex().flex_col().child(this.renderBody(t))
        .when(!isInSidePanel(), (el) => el.child(this.renderFloatingButtons(t))));
  }
}
