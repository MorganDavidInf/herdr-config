import { View, div } from "gpui-kit";
import { v_flex, h_flex, Scrollbar, v_virtual_list, Popover } from "gpui-base";
import { exec, readTextFile, watchFolder, theme, settings, window, props, checking, spaces, panes, focused } from "herdr";
import { getLanguageForPath, tokenizeLineForLanguage } from "./syntax.js";
import { ViewKinds, findRepositoryRootForFolder, resolveViewInRepository, listViewChoicesForRepository, getChoiceKeyForView } from "./view-resolution.js";

// Two ways in:
// - `git pretty-diff` (~/.local/bin/git-pretty-diff) opens a pane with props { root, view }: pinned to that repository.
// - The Changes panel (layouts/main-custom.json, block "changes") opens it without props: it follows the
//   focused terminal's repository and starts on uncommitted changes.
// The dropdown in the header switches the view either way. See view-resolution.js for views.
//
// `git pretty-diff` without --split shows its view in the Changes panel instead: it writes
// { root, view, at } to ~/.local/state/git-pretty-diff/request.json and shows the panel, which watches that file.
const REQUEST_FOLDER = ".local/state/git-pretty-diff", REQUEST_FILE = "request.json";
// A panel started by the request itself (never shown before) picks up a request this recent.
const REQUEST_FRESH_FOR_MS = 30000;
const COPIED_NOTICE_MS = 1500;
const FILE_ROW_HEIGHT = 28, FILE_LIST_PADDING = 12, FILE_LIST_MIN_HEIGHT = 44;
const FILE_LIST_HEIGHT_STORAGE_KEY = "fileListHeight";

// Reads write nothing under .git (no index refresh or lock, no fsmonitor cookie),
// so the folder watch doesn't see our own reads.
const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false"];
const DIFF = ["--no-color", "--no-ext-diff", "--no-textconv", "--no-renames"];
const MAX_FILES = 1000, MAX_LINES = 3000, MAX_LINE_LENGTH = 4000;
const KIND_LABELS = { working: "Uncommitted", commit: "Commit", branch: "Branch", compare: "Compare", files: "Files" };

const countLines = (text) => text ? text.split("\n").length - Number(text.endsWith("\n")) : 0;
const wideGlyph = /[\p{Ideographic}\p{Emoji_Presentation}\p{Extended_Pictographic}\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\ufe10-\ufe19\ufe30-\ufe6f\uff01-\uff60\uffe0-\uffe6]/gu;

// Keep room for spacing marks and give wide glyphs at least two columns.
function displayColumns(text) {
  let columns = text.length;
  for (const glyph of text.match(wideGlyph) ?? []) {
    if (glyph.length === 1) columns++;
  }
  return columns;
}

const rowHeight = (size) => Math.ceil(size * 1.8), charWidth = (size) => size * 0.64;

// Text draws a tab as nothing: pad each to the next 4-column stop.
const untab = (text) => text.replace(/[^\t]*\t/g, (s) => s.slice(0, -1).padEnd((s.length - 1) - (s.length - 1) % 4 + 4));

/**
 * Numbers each diff line once, so a frame only draws the rows on screen.
 * `at` is the new-side line to open in Zed: a removed line opens where it was.
 */
function getNumberedRowsFromDiffLines(lines) {
  let old = 0, next = 0;
  return lines.map((line) => {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
    if (hunk) { old = +hunk[1]; next = +hunk[2]; return { kind: "@", text: line, at: Math.max(1, next) }; }
    const kind = line[0], text = untab(line.slice(1)) || " ";
    if (kind === "-") return { kind, oldNumber: old++, at: Math.max(1, next), text };
    if (kind === "+") { const at = next++; return { kind, newNumber: at, at, text }; }
    if (kind === " ") { const at = next++; return { kind, oldNumber: old++, newNumber: at, at, text }; }
    return { kind: "", text: line };
  });
}

function addSyntaxRunsToRows(rows, path) {
  const language = getLanguageForPath(path);
  let state = { inBlockComment: false, inTemplate: false };
  for (const row of rows) {
    if (row.kind === "@") { state = { inBlockComment: false, inTemplate: false }; continue; }
    row.runs = row.kind ? tokenizeLineForLanguage(row.text, language, state) : [{ kind: "plain", text: row.text }];
  }
}

function parseNumstatTotalsByPath(output) {
  const totals = {};
  for (const entry of output.split("\0")) {
    const [add, del, ...parts] = entry.split("\t");
    if (!parts.length) continue;
    totals[parts.join("\t")] = { add: Number(add) || 0, del: Number(del) || 0, binary: add === "-" };
  }
  return totals;
}

// Red and green mean removed and added here, so tokens avoid ansi1/ansi2 and stay dark enough for the tints.
function getSyntaxColorsForTheme(t) {
  return { plain: t.foreground, keyword: t.ansi5, string: t.ansi4, comment: t.dim, number: t.ansi6, type: t.ansi6, function: t.ansi4 };
}

// Alpha suffixes on theme colors: row tint, line-number tint, hover tint.
const ROW_TINT_ALPHA = "26", GUTTER_TINT_ALPHA = "40", HOVER_TINT_ALPHA = "3a";
const CHANGE_EDGE_WIDTH = 3, MARKER_WIDTH = 22, HUNK_HINT_RIGHT_PADDING = 18;

function getDiffMarkerForRowKind(kind) {
  if (kind === "+") return "+";
  if (kind === "-") return "−";
  return "";
}

function getChangeColorForRowKind(kind, t) {
  if (kind === "+") return t.ansi2;
  if (kind === "-") return t.ansi1;
  return null;
}

function getFileCountLabel(count) {
  return count === 1 ? "1 file" : `${count} files`;
}

// "@@ -135,9 +135,10 @@ export class X" → range "-135,9 +135,10", context "export class X".
function splitHunkHeaderIntoRangeAndContext(text) {
  const match = /^@@ (.*?) @@ ?(.*)$/.exec(text);
  if (!match) return { range: text, context: "" };
  return { range: match[1], context: match[2] };
}

function getStatusColor(status, t) {
  if (status === "A") return t.ansi2;
  if (status === "D") return t.ansi1;
  return t.blocked;
}

// The focused terminal's folder. With a mod pane focused (such as a diff pane), a terminal in the same tab.
function getFocusedTerminalFolder() {
  const f = focused();
  if (!f) return null;
  if (f.terminal) {
    const pane = f.pane ? panes().find((p) => p.pane === f.pane) : null;
    return pane?.cwd || f.cwd || null;
  }
  const terminalInTab = panes().find((p) => p.tab === f.tab && p.terminal && p.cwd);
  return terminalInTab?.cwd ?? spaces().find((s) => s.active)?.folder ?? null;
}

export default class PrettyDiff extends View {
  init(initialProps, cx) {
    const given = initialProps ?? props() ?? {};
    this.pinnedRoot = given.root ?? null;
    this.root = this.pinnedRoot;
    this.view = given.view ?? { kind: ViewKinds.WORKING };
    this.resolved = null;
    this.files = []; this.rows = []; this.longest = 0; this.gutterChars = 3;
    this.open = null; this.closedByUser = false; this.loading = false; this.error = null; this.note = null;
    this.limited = false; this.dirty = false; this.generation = 0;
    this.menuOpen = false; this.choices = null;
    // null: the list sizes itself; a number: the height the person dragged it to (kept across reloads).
    this.fileListHeight = Number(localStorage.getItem(FILE_LIST_HEIGHT_STORAGE_KEY)) || null;
    this.fileListDrag = null;
    if (checking()) return;
    if (this.root) this.reload(cx);
    this.watchRepositoryForEdits(cx);
    if (!this.pinnedRoot) this.watchForDiffRequests(cx);
    cx.timer.every(1000, (cx) => {
      if (this.copiedRootAt && Date.now() - this.copiedRootAt > COPIED_NOTICE_MS) { this.copiedRootAt = null; cx.notify(); }
      if (!this.pinnedRoot) this.followFocusedRepository(cx);
      if (this.dirty && this.showsWorkingTree() && !this.loading && window()?.visible !== false) { this.dirty = false; this.reload(cx); }
    });
  }

  close() { this.watching?.cancel(); }

  // Panel mode: show what `git pretty-diff` asked for. Starts with any fresh request, then waits for new ones.
  watchForDiffRequests(cx) {
    this.lastRequestAt = Date.now() - REQUEST_FRESH_FOR_MS;
    cx.spawn(async (cx) => {
      const home = (await exec("/bin/sh", ["-c", "printf %s \"$HOME\""])).stdout;
      const folder = `${home}/${REQUEST_FOLDER}`;
      await exec("/bin/mkdir", ["-p", folder]);
      for (;;) {
        await this.applyDiffRequestFromFile(`${folder}/${REQUEST_FILE}`, cx);
        try { await watchFolder(folder); } catch { return; }
        await cx.sleep(50);
      }
    });
  }

  async applyDiffRequestFromFile(path, cx) {
    const text = await readTextFile(path).catch(() => null);
    let request;
    try { request = text ? JSON.parse(text) : null; } catch { return; }
    if (typeof request?.root !== "string" || typeof request?.view?.kind !== "string" || typeof request?.at !== "number") return;
    if (request.at <= this.lastRequestAt) return;
    this.lastRequestAt = request.at;
    this.switchRepositoryAndView(request.root, request.view, cx);
  }

  // Panel mode: switch to the focused terminal's repository. Non-repository folders keep the last one.
  followFocusedRepository(cx) {
    const folder = getFocusedTerminalFolder();
    if (!folder || folder === this.followedFolder) return;
    this.followedFolder = folder;
    cx.spawn(async (cx) => {
      const root = await findRepositoryRootForFolder(folder);
      if (!root || root === this.root || this.followedFolder !== folder) return;
      this.switchRepositoryAndView(root, { kind: ViewKinds.WORKING }, cx);
    });
  }

  switchRepositoryAndView(root, view, cx) {
    const repositoryChanged = root !== this.root;
    this.root = root; this.view = view; this.resolved = null; this.choices = repositoryChanged ? null : this.choices;
    this.files = []; this.open = null; this.closedByUser = false; this.error = null; this.note = null;
    this.setLines([], "");
    if (repositoryChanged) this.watchRepositoryForEdits(cx);
    this.reload(cx);
    cx.notify();
  }

  showsWorkingTree() {
    if (this.view.kind === ViewKinds.FILES) return false;
    return this.resolved ? !this.resolved.head : this.view.kind === ViewKinds.WORKING || this.view.kind === ViewKinds.BRANCH;
  }

  revisions() { return this.resolved.head ? [this.resolved.base, this.resolved.head] : [this.resolved.base]; }

  async git(args, okCodes = [0]) {
    const result = await exec("git", [...READ, ...args], { cwd: this.root });
    if (!okCodes.includes(result.code)) throw new Error((result.stderr || result.stdout || `git exited ${result.code}`).trim());
    return result.stdout;
  }

  // One watch per repository; a newer watch ends the older loop.
  watchRepositoryForEdits(cx) {
    this.watching?.cancel();
    const root = this.root;
    if (!root) return;
    const token = this.watchToken = Symbol("watch");
    cx.spawn(async (cx) => {
      while (this.watchToken === token) {
        try {
          this.watching = watchFolder(root);
          const paths = await this.watching;
          if (paths.some((p) => !p.includes("/.git/") || /\/\.git\/(HEAD|index)$/.test(p))) this.dirty = true;
        } catch { return; }
        await cx.sleep(200);
      }
    });
  }

  async listChangedFiles() {
    const s = this.view;
    if (s.kind === ViewKinds.FILES) {
      const totals = Object.values(parseNumstatTotalsByPath(await this.git(["diff", "--no-index", "--numstat", "-z", "--", s.old, s.new], [0, 1])));
      return [{ path: s.new, status: "M", add: totals[0]?.add ?? 0, del: totals[0]?.del ?? 0, binary: totals[0]?.binary ?? false }];
    }
    const revisions = this.revisions();
    const [nameStatus, numstat, untracked] = await Promise.all([
      this.git(["diff", "--name-status", "-z", "--no-renames", ...revisions]),
      this.git(["diff", "--numstat", "-z", "--no-renames", ...revisions]),
      this.showsWorkingTree() && this.resolved.untracked ? this.git(["ls-files", "--others", "--exclude-standard", "-z"]) : Promise.resolve(""),
    ]);
    const totals = parseNumstatTotalsByPath(numstat), files = [], parts = nameStatus.split("\0");
    for (let i = 0; i + 1 < parts.length; i += 2) {
      const status = parts[i][0], path = parts[i + 1];
      files.push({ path, status: status === "U" ? "M" : status, ...(totals[path] ?? { add: 0, del: 0 }) });
    }
    for (const path of untracked.split("\0").filter(Boolean)) files.push({ path, status: "A", untracked: true, add: 0, del: 0 });
    return files.sort((a, b) => a.path.localeCompare(b.path));
  }

  reload(cx) {
    const generation = ++this.generation;
    this.loading = true;
    cx.spawn(async (cx) => {
      try {
        const resolved = await resolveViewInRepository(this.root, this.view);
        if (generation !== this.generation) return;
        this.resolved = resolved;
        const files = await this.listChangedFiles();
        if (generation !== this.generation) return;
        this.files = files.slice(0, MAX_FILES); this.limited = files.length > MAX_FILES; this.error = null;
        if (this.open && !this.files.some((f) => f.path === this.open)) this.open = null;
        if (!this.open && !this.closedByUser && this.files.length) this.open = this.files[0].path;
        if (this.open) await this.loadDiff(this.open, generation);
        else this.setLines([], "");
      } catch (e) {
        if (generation === this.generation) this.error = String(e?.message ?? e);
      } finally {
        if (generation === this.generation) this.loading = false;
        cx.notify();
      }
    });
  }

  async readDiffLines(file) {
    const s = this.view;
    if (file.untracked) {
      const text = await readTextFile(`${this.root}/${file.path}`).catch(() => null);
      if (text === null) return ["Cannot preview this file (binary, too large, or unreadable)"];
      if (text.includes("\0")) return ["Binary file · no text diff"];
      file.add = countLines(text);
      return [`@@ -0,0 +1,${file.add} @@`, ...text.slice(0, 400000).replace(/\n$/, "").split("\n").slice(0, MAX_LINES).map((l) => `+${l}`)];
    }
    const output = s.kind === ViewKinds.FILES
      ? await this.git(["diff", "--no-index", ...DIFF, "--", s.old, s.new], [0, 1])
      : await this.git(["diff", ...DIFF, ...this.revisions(), "--", file.path]);
    const all = output.replace(/\n$/, "").split("\n"), first = all.findIndex((l) => l.startsWith("@@"));
    if (first < 0) return [file.binary ? "Binary file changed" : "No text changes (mode or permissions only)"];
    return all.slice(first);
  }

  async loadDiff(path, generation) {
    const file = this.files.find((f) => f.path === path);
    if (!file) return;
    const lines = await this.readDiffLines(file);
    if (generation !== this.generation || this.open !== path) return;
    this.setLines(lines.slice(0, MAX_LINES).map((l) => l.length > MAX_LINE_LENGTH ? `${l.slice(0, MAX_LINE_LENGTH)}… (line truncated)` : l), path);
  }

  setLines(lines, path) {
    this.rows = getNumberedRowsFromDiffLines(lines);
    addSyntaxRunsToRows(this.rows, path);
    this.longest = Math.max(0, ...this.rows.map((row) => displayColumns(row.text)));
    const biggest = Math.max(0, ...this.rows.map((row) => Math.max(row.oldNumber ?? 0, row.newNumber ?? 0)));
    this.gutterChars = Math.max(3, String(biggest).length);
  }

  pick(path, cx) {
    this.open = this.open === path ? null : path; this.closedByUser = !this.open; this.note = null;
    this.setLines([], "");
    const generation = this.generation;
    if (this.open) cx.spawn(async (cx) => {
      try { await this.loadDiff(path, generation); }
      catch (e) { if (this.open === path) this.note = `Cannot preview this diff: ${e?.message ?? e}`; }
      cx.notify();
    });
    cx.notify();
  }

  openInZed(path, line, cx) {
    const target = this.view.kind === ViewKinds.FILES ? this.view.new : `${this.root}/${path}`;
    cx.spawn(async (cx) => {
      const result = await exec("zed", ["-e", line ? `${target}:${line}` : target]).catch((e) => ({ code: -1, stderr: String(e) }));
      this.note = result.code === 0 ? null : `Couldn't open Zed: ${(result.stderr || "").trim()}`;
      cx.notify();
    });
  }

  firstChangedLine() { return this.rows.find((row) => row.kind === "+" || row.kind === "-")?.at ?? 1; }

  gutter(size) { return Math.ceil(this.gutterChars * charWidth(size)) + 12; }

  // Everything left of the code text: change edge, both line numbers and the marker.
  leftColumnsWidth(size) { return CHANGE_EDGE_WIDTH + this.gutter(size) * 2 + MARKER_WIDTH; }

  lineNumber(number, t, size, changeColor) {
    return div().w(this.gutter(size)).h_full().flex_none().flex().items_center().justify_end().pr(8)
      .text_color(changeColor ?? t.dim).when(Boolean(changeColor), (e) => e.bg(changeColor + GUTTER_TINT_ALPHA))
      .child(number === undefined ? "" : String(number));
  }

  // Inside the virtual list: styling only, never handlers (clicks go through on_item_click).
  hunkHeaderRow(row, index, t, size, openable) {
    const { range, context } = splitHunkHeaderIntoRangeAndContext(row.text);
    const visibleWidth = this.diffViewportWidth;
    return h_flex().id(`r-${index}`).w_full().h(rowHeight(size)).flex_none().items_center()
      .bg(t.accent + "14").border_t(1).border_b(1).border_color(t.accent + "26").text_color(t.muted)
      .when(openable, (e) => e.cursor_pointer().hover((s) => s.bg(t.accent + "24")))
      .child(h_flex().h_full().flex_none().items_center().gap(10).pl(CHANGE_EDGE_WIDTH + 12).pr(HUNK_HINT_RIGHT_PADDING)
        .when(Boolean(visibleWidth), (e) => e.w(visibleWidth)).when(!visibleWidth, (e) => e.w_full())
        .child(div().flex_none().text_color(t.accent).child(`@@ ${range} @@`))
        .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(context))
        .when(openable, (e) => e.child(div().flex_none().text_size(11).font_medium().text_color(t.accent).child(`Open line ${row.at} ↗`))));
  }

  diffRow(row, index, t, size, colors, openable) {
    if (row.kind === "@") return this.hunkHeaderRow(row, index, t, size, openable);
    const changeColor = getChangeColorForRowKind(row.kind, t);
    const clickable = openable && row.kind !== "";
    return h_flex().id(`r-${index}`).w_full().h(rowHeight(size)).flex_none().items_center()
      .when(Boolean(changeColor), (e) => e.bg(changeColor + ROW_TINT_ALPHA))
      .when(clickable && Boolean(changeColor), (e) => e.cursor_pointer().hover((s) => s.bg(changeColor + HOVER_TINT_ALPHA)))
      .when(clickable && !changeColor, (e) => e.cursor_pointer().hover((s) => s.bg(t.hover)))
      .child(div().w(CHANGE_EDGE_WIDTH).h_full().flex_none().when(Boolean(changeColor), (e) => e.bg(changeColor)))
      .child(this.lineNumber(row.oldNumber, t, size, changeColor))
      .child(this.lineNumber(row.newNumber, t, size, changeColor))
      .child(div().w(MARKER_WIDTH).flex_none().text_center().font_semibold().when(Boolean(changeColor), (e) => e.text_color(changeColor)).child(getDiffMarkerForRowKind(row.kind)))
      .child(h_flex().flex_1().min_w(0).children((row.runs ?? [{ kind: "plain", text: row.text }]).map((run) => div().flex_none().text_color(colors[run.kind] ?? colors.plain).when(run.kind === "comment", (e) => e.italic()).child(run.text))));
  }

  kindBadge(t) {
    const label = (KIND_LABELS[this.view.kind] ?? "Diff").toUpperCase();
    return div().flex_none().px(6).py(1).rounded(4).bg(t.accent + "1f").text_color(t.accent).text_size(10).font_semibold().child(label);
  }

  refreshLink(t) {
    return div().id("refresh").flex_none().px(8).py(2).rounded(6).text_size(11).text_color(t.muted).cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.accent)).on_click((_e, cx) => this.reload(cx))
      .child(this.loading ? "Refreshing…" : "↻ Refresh");
  }

  setMenuOpen(open, cx) {
    this.menuOpen = open;
    if (open && this.root) {
      const root = this.root;
      cx.spawn(async (cx) => {
        const choices = await listViewChoicesForRepository(root).catch(() => null);
        if (this.root === root) { this.choices = choices; cx.notify(); }
      });
    }
    cx.notify();
  }

  chooseView(view, cx) {
    this.setMenuOpen(false, cx);
    this.switchRepositoryAndView(this.root, view, cx);
  }

  viewChoiceRow(choice, selectedKey, t) {
    const selected = choice.key === selectedKey;
    return h_flex().id(`choice-${choice.key}`).flex_none().px(8).py(5).gap(8).items_center().rounded(6).cursor_pointer()
      .when(selected, (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => this.chooseView(choice.view, cx))
      .child(div().w(12).flex_none().text_color(t.accent).child(selected ? "✓" : ""))
      .child(v_flex().flex_1().min_w(0)
        .child(div().truncate().text_size(12).child(choice.label))
        .child(div().truncate().text_size(10.5).text_color(t.dim).child(choice.detail)));
  }

  viewMenu(t) {
    const selectedKey = getChoiceKeyForView(this.view.kind === ViewKinds.COMMIT && this.resolved?.head ? { ...this.view, rev: this.resolved.head } : this.view);
    const choices = this.choices ?? [];
    const sectionLabel = (text) => div().px(8).pt(8).pb(4).text_size(10).font_semibold().text_color(t.dim).child(text.toUpperCase());
    return v_flex().id("pretty-diff-view-menu").w(380).max_h(440).overflow_y_scroll().p(4).rounded(8)
      .bg(t.popover).border_1().border_color(t.border).text_color(t.foreground)
      .when(!this.choices, (e) => e.child(div().p(8).text_size(11).text_color(t.dim).child("Loading…")))
      .children(choices.slice(0, 2).map((c) => this.viewChoiceRow(c, selectedKey, t)))
      .when(choices.length > 2, (e) => e.child(sectionLabel("Recent commits")))
      .children(choices.slice(2).map((c) => this.viewChoiceRow(c, selectedKey, t)));
  }

  viewMenuTrigger(t) {
    // The Popover around the trigger has no box, so flex can't shrink it: cap it from the measured width,
    // leaving room for the Refresh link.
    const maxWidth = this.diffViewportWidth ? this.diffViewportWidth - (this.showsWorkingTree() ? 120 : 30) : null;
    return h_flex().id("pretty-diff-view-trigger").flex_1().min_w(0).when(Boolean(maxWidth), (e) => e.max_w(maxWidth)).gap(8).items_center().px(6).py(3).ml(-6).rounded(6).cursor_pointer()
      .when(this.menuOpen, (e) => e.bg(t.hover)).hover((s) => s.bg(t.hover))
      .child(this.kindBadge(t))
      .child(div().flex_1().min_w(0).truncate().text_size(14).font_semibold().child(this.resolved?.title ?? "Diff"))
      .child(div().flex_none().text_size(11).text_color(t.dim).child("▾"));
  }

  header(t) {
    const add = this.files.reduce((n, f) => n + f.add, 0), del = this.files.reduce((n, f) => n + f.del, 0);
    return v_flex().flex_none().px(14).pt(10).pb(10).gap(4).border_b(1).border_color(t.border)
      .child(h_flex().gap(8).items_center()
        // A Popover has no box of its own: the wrapper sizes it.
        .child(h_flex().flex_1().min_w(0).child(Popover.new("pretty-diff-view-popover").anchor("top_left")
          .open(this.menuOpen).on_open_change((open, cx) => this.setMenuOpen(open, cx))
          .trigger(this.viewMenuTrigger(t))
          .content(this.viewMenu(t))))
        .when(this.showsWorkingTree(), (e) => e.child(this.refreshLink(t))))
      .child(h_flex().gap(8).items_center().text_size(11).text_color(t.dim)
        .child(div().flex_1().min_w(0).truncate().child(this.resolved?.subtitle ?? ""))
        .child(div().flex_none().px(5).py(1).rounded(4).border_1().border_color(t.border).text_size(10).text_color(t.muted).child(getFileCountLabel(this.files.length)))
        .child(div().flex_none().font_medium().text_color(t.ansi2).child(`+${add}`))
        .child(div().flex_none().font_medium().text_color(t.ansi1).child(`−${del}`)));
  }

  getEmptyFileListText() {
    if (this.error) return this.error;
    if (this.loading) return "Loading changes…";
    if (this.root) return "No changes";
    return "Focus a terminal in a git repository";
  }

  fileList(t) {
    const emptyText = this.getEmptyFileListText();
    const naturalHeight = this.files.length * FILE_ROW_HEIGHT + FILE_LIST_PADDING;
    const draggedHeight = this.fileListHeight === null ? null : Math.max(FILE_LIST_MIN_HEIGHT, Math.min(this.fileListHeight, naturalHeight));
    return div().id("pretty-diff-list-area").relative()
      .when(draggedHeight === null, (e) => e.flex_1().min_h(FILE_LIST_MIN_HEIGHT).max_h(naturalHeight))
      .when(draggedHeight !== null, (e) => e.flex_none().h(draggedHeight))
      .on_size_change((measured) => { this.measuredFileListHeight = measured.height / (settings().zoom || 1); })
      .child(v_flex().id("pretty-diff-list").absolute().inset_0().overflow_y_scroll().p(6).children(this.files.map((f) => {
        const parts = f.path.split("/"), name = parts.pop();
        return h_flex().id(`file-${f.path}`).h(28).flex_none().px(8).gap(8).items_center().rounded(7).cursor_pointer()
          .when(this.open === f.path, (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.pick(f.path, cx))
          .child(div().w(14).text_size(11).font_semibold().text_color(getStatusColor(f.status, t)).child(f.status))
          .child(h_flex().flex_1().min_w(0).child(div().text_color(t.dim).truncate().child(parts.length ? parts.join("/") + "/" : "")).child(div().max_w(260).min_w(0).truncate().child(name)))
          .when(f.add > 0, (e) => e.child(div().text_size(11).text_color(t.ansi2).child(`+${f.add}`)))
          .when(f.del > 0, (e) => e.child(div().text_size(11).text_color(t.ansi1).child(`−${f.del}`)));
      })).when(!this.files.length, (e) => e.child(div().p(8).text_color(this.error ? t.ansi1 : t.dim).child(emptyText))))
      .child(Scrollbar.vertical("pretty-diff-list").absolute().inset_0());
  }

  // The repository's full path, floating bottom right over the diff: click to copy (handy for reaching a worktree).
  repositoryPathPill(t) {
    const copied = Boolean(this.copiedRootAt);
    return div().id("repository-path").absolute().bottom(8).right(14).max_w(360).px(8).py(2).rounded(6)
      .bg(t.surface).border_1().border_color(t.border).font_family(settings().ui_font_family ?? null)
      .truncate().text_size(10.5).cursor_pointer()
      .text_color(copied ? t.ansi2 : t.dim).hover((s) => s.text_color(t.accent).border_color(t.accent))
      .tooltip("Copy the repository path")
      .on_click((_e, cx) => { cx.write_to_clipboard(this.root); this.copiedRootAt = Date.now(); cx.notify(); })
      .child(copied ? "Copied ✓" : this.root);
  }

  // A strip under the file list; dragging it sets the list's height.
  fileListResizer(t) {
    return div().id("file-list-resizer").flex_none().h(6).w_full().cursor_row_resize()
      .when(Boolean(this.fileListDrag), (e) => e.bg(t.accent + "33")).hover((s) => s.bg(t.accent + "22"))
      .on_mouse_down("left", (event, cx) => {
        this.fileListDrag = { startY: event.position.y, startHeight: this.fileListHeight ?? this.measuredFileListHeight ?? FILE_LIST_MIN_HEIGHT };
        cx.notify();
      });
  }

  followFileListDrag(event, cx) {
    if (!this.fileListDrag) return;
    if (event.pressed_button !== "left") { this.endFileListDrag(cx); return; }
    const moved = (event.position.y - this.fileListDrag.startY) / (settings().zoom || 1);
    this.fileListHeight = Math.max(FILE_LIST_MIN_HEIGHT, Math.round(this.fileListDrag.startHeight + moved));
    cx.notify();
  }

  endFileListDrag(cx) {
    if (!this.fileListDrag) return;
    this.fileListDrag = null;
    if (this.fileListHeight !== null) localStorage.setItem(FILE_LIST_HEIGHT_STORAGE_KEY, String(this.fileListHeight));
    cx.notify();
  }

  openInZedButton(t) {
    return div().id("open-in-zed").flex_none().h(24).px(10).flex().items_center().gap(4).rounded(6).border_1().border_color(t.input)
      .bg(t.background).text_size(11).font_medium().cursor_pointer()
      .hover((s) => s.bg(t.accent + "14").border_color(t.accent).text_color(t.accent))
      .tooltip("Opens the first change. Click any line to open it there.")
      .on_click((_e, cx) => this.openInZed(this.open, this.firstChangedLine(), cx))
      .child("Open in Zed ↗");
  }

  fileBar(t, openable) {
    const parts = this.open.split("/"), name = parts.pop();
    return h_flex().flex_none().h(36).px(14).gap(8).items_center().border_b(1).border_color(t.border).bg(t.surface).text_size(12)
      .child(h_flex().flex_1().min_w(0).child(div().text_color(t.dim).truncate().child(parts.length ? parts.join("/") + "/" : "")).child(div().flex_none().font_semibold().child(name)))
      .when(openable, (e) => e.child(this.openInZedButton(t)));
  }

  render(cx) {
    const t = theme(), size = settings().font_size, colors = getSyntaxColorsForTheme(t);
    const openFile = this.files.find((f) => f.path === this.open);
    const openable = Boolean(openFile && openFile.status !== "D");
    const minWidth = Math.max(300, this.longest * charWidth(size) + this.leftColumnsWidth(size) + 40);
    return v_flex().id("pretty-diff").size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(13)
      .rounded(10).bg(t.background).border_1().border_color(t.border)
      .child(this.header(t))
      .child(this.fileList(t))
      .when(this.files.length > 0, (el) => el.child(this.fileListResizer(t)))
      .when(this.limited, (el) => el.child(div().px(12).py(4).text_size(11).text_color(t.dim).child(`Showing the first ${MAX_FILES} changed files`)))
      .when(Boolean(this.open), (el) => el.child(this.fileBar(t, openable)))
      .child(div().id("pretty-diff-viewport").flex_1().min_h(0).relative().font_family(settings().font_family ?? "JetBrains Mono").text_size(size)
        // Hunk headers span the visible width, so their "Open line" hint stays on screen.
        .on_size_change((measured, cx) => {
          const width = Math.floor(measured.width / (settings().zoom || 1));
          if (width !== this.diffViewportWidth) { this.diffViewportWidth = width; cx.notify(); }
        })
        .child(div().id("pretty-diff-x").size_full().overflow_x_scrollbar()
          .child(div().w_full().min_w(minWidth).h_full().child(v_virtual_list("pretty-diff-rows", this.rows.length, rowHeight(size), (i) => String(i),
            (range) => this.rows.slice(range.start, range.end).map((row, offset) => this.diffRow(row, range.start + offset, t, size, colors, openable)))
            // Rows can't hold handlers: one click handler for the list, keyed by row index.
            .on_item_click((key, cx) => { const row = this.rows[Number(key)]; if (openable && row?.at) this.openInZed(this.open, row.at, cx); })
            .size_full())))
        .child(Scrollbar.vertical("pretty-diff-rows").viewport_from_layout().absolute().inset_0())
        .when(!this.open && this.files.length > 0, (e) => e.child(div().absolute().top(6).px(12).text_size(11).text_color(t.dim).child("Select a file to view its changes")))
        .when(Boolean(this.open) && !this.rows.length, (e) => e.child(div().absolute().top(6).px(12).text_size(11).text_color(this.error ? t.ansi1 : t.dim).child(this.error ?? "Loading diff…")))
        .when(Boolean(this.root), (e) => e.child(this.repositoryPathPill(t))))
      .when(Boolean(this.note), (e) => e.child(div().flex_none().px(12).py(6).border_t(1).border_color(t.border).text_size(11).text_color(t.ansi1).child(this.note)))
      .on_window_mouse_move((event, cx) => this.followFileListDrag(event, cx))
      .on_window_mouse_up("left", (_event, cx) => this.endFileListDrag(cx));
  }
}
