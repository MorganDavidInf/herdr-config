// Find a Markdown file under a folder (recursively) and show it in the markdown viewer, which opens
// this as a dialog when its file name is clicked. Type to fuzzy filter (space-separated terms, all
// must match), ↑/↓ to move, Enter to open, Esc to leave.
// Props: { root, requestKey, target, overlay }. Enter writes { ...target, file, at } to
// shared(requestKey); the viewer copy that target names opens it.

import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, ScrollHandle } from "gpui-base";
import { exec, props, closeOverlay, setShared, theme, checking } from "herdr";

const MARKDOWN_GLOB = "*.{md,markdown,mdx}";
const MAX_SHOWN_RESULTS = 200;
// Gitignored folders (local-plans/) count too, but not build output or dependencies.
const SKIPPED_FOLDER_GLOBS = ["!**/node_modules/**", "!**/dist/**", "!**/build/**"];

const fileNameStartOf = (path) => path.lastIndexOf("/") + 1;
const isWordBoundary = (text, index) => index === 0 || "/-_. ".includes(text[index - 1]);

// A term scores highest as a substring (more in the file name, or starting a word), else as its
// letters in order (more when consecutive or starting a word). null: no match.
function scoreTermAgainstPath(term, lowerPath) {
  const fileNameStart = fileNameStartOf(lowerPath);
  const substringAt = lowerPath.lastIndexOf(term);
  if (substringAt >= 0) {
    return 1000 + term.length * 10 + (isWordBoundary(lowerPath, substringAt) ? 200 : 0) + (substringAt >= fileNameStart ? 300 : 0);
  }
  let score = 0;
  let previousIndex = -2;
  let searchFrom = 0;
  for (const char of term) {
    const index = lowerPath.indexOf(char, searchFrom);
    if (index < 0) return null;
    score += 1 + (index === previousIndex + 1 ? 5 : 0) + (isWordBoundary(lowerPath, index) ? 3 : 0) + (index >= fileNameStart ? 2 : 0);
    previousIndex = index;
    searchFrom = index + 1;
  }
  return score;
}

function rankPathsByFuzzyQuery(paths, query) {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [...paths].sort();
  const scored = [];
  for (const path of paths) {
    const lowerPath = path.toLowerCase();
    let total = 0;
    for (const term of terms) {
      const score = scoreTermAgainstPath(term, lowerPath);
      if (score === null) {
        total = null;
        break;
      }
      total += score;
    }
    if (total !== null) scored.push({ path, score: total });
  }
  scored.sort((a, b) => b.score - a.score || a.path.length - b.path.length || a.path.localeCompare(b.path));
  return scored.map((s) => s.path);
}

// Paths relative to root. rg exits 1 when it finds nothing.
async function listMarkdownFilesUnder(root, { includeGitignored }) {
  const args = ["--files", "-g", MARKDOWN_GLOB];
  if (includeGitignored) args.push("--no-ignore", ...SKIPPED_FOLDER_GLOBS.flatMap((glob) => ["-g", glob]));
  const result = await exec("rg", args, { cwd: root, timeout: 60000 });
  if (result.code !== 0 && result.code !== 1) throw new Error((result.stderr || "rg failed").trim());
  return result.stdout.split("\n").filter(Boolean);
}

export default class MarkdownFinder extends View {
  init(_props, cx) {
    this.root = props()?.root ?? "";
    this.paths = [];
    this.results = [];
    this.selectedIndex = 0;
    this.loading = true;
    this.error = "";
    this.scroll = ScrollHandle.new();
    this.handle = cx.focus_handle();
    this.input = InputState.new({ placeholder: "Find a Markdown file…" });
    this.input.on("change", (_e, cx) => {
      this.refilter();
      cx.notify();
    });
    this.input.on("submit", () => this.openSelected());
    this.input.focus();
    cx.timer.after(600, () => this.input.focus());
    if (!checking()) this.loadPaths(cx);
  }

  async close() {
    this.input.release();
  }

  loadPaths(cx) {
    cx.spawn(async (cx) => {
      try {
        // The gitignore-respecting listing is instant; the full one can take seconds on a big repo.
        this.paths = await listMarkdownFilesUnder(this.root, { includeGitignored: false });
        this.refilter({ keepSelectedFile: true });
        cx.notify();
        this.paths = await listMarkdownFilesUnder(this.root, { includeGitignored: true });
        this.refilter({ keepSelectedFile: true });
      } catch (e) {
        this.error = `Couldn't list files: ${e?.message ?? e}`;
      }
      this.loading = false;
      cx.notify();
    });
  }

  // keepSelectedFile: a slower listing arrived, so the selection stays on its file; typing resets it.
  refilter({ keepSelectedFile = false } = {}) {
    const selectedPath = this.results[this.selectedIndex];
    this.results = rankPathsByFuzzyQuery(this.paths, this.input.value()).slice(0, MAX_SHOWN_RESULTS);
    this.selectedIndex = keepSelectedFile ? Math.max(0, this.results.indexOf(selectedPath)) : 0;
    this.scroll.scroll_to_item(this.selectedIndex);
  }

  moveSelection(step) {
    if (this.results.length === 0) return;
    this.selectedIndex = (this.selectedIndex + step + this.results.length) % this.results.length;
    this.scroll.scroll_to_item(this.selectedIndex);
  }

  openSelected() {
    const path = this.results[this.selectedIndex];
    if (!path) return;
    const { requestKey, target } = props();
    setShared(requestKey, { ...target, file: `${this.root}/${path}`, at: Date.now() });
    this.dismiss();
  }

  dismiss() {
    closeOverlay(props().overlay);
  }

  key(e, cx) {
    if (e.key === "escape") this.dismiss();
    else if (e.key === "down") this.moveSelection(1);
    else if (e.key === "up") this.moveSelection(-1);
    else return;
    cx.stop_propagation();
    cx.notify();
  }

  renderRow(t, path, index) {
    const fileNameStart = fileNameStartOf(path);
    const selected = index === this.selectedIndex;
    return h_flex()
      .id(`mdf-${path}`)
      .flex_none()
      .h(30)
      .px(10)
      .gap(8)
      .items_center()
      .rounded(7)
      .cursor_pointer()
      .when(selected, (el) => el.bg(t.hover))
      .hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => {
        this.selectedIndex = index;
        this.openSelected();
        cx.notify();
      })
      .child(div().flex_none().text_color(t.foreground).when(selected, (el) => el.font_semibold()).child(path.slice(fileNameStart)))
      .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(path.slice(0, fileNameStart)));
  }

  renderStatus(t) {
    const message = this.error || (this.loading ? `${this.results.length} found, still looking…` : `${this.results.length}${this.results.length === MAX_SHOWN_RESULTS ? "+" : ""} found`);
    return div().flex_none().text_size(11).text_color(this.error ? t.blocked : t.dim).child(message);
  }

  render() {
    const t = theme();
    return v_flex()
      .id("markdown-finder")
      .track_focus(this.handle)
      .on_key_down((e, cx) => this.key(e, cx))
      .size_full()
      .min_h(0)
      .p(16)
      .gap(10)
      .bg(t.popover)
      .text_size(13)
      .child(h_flex().flex_none().gap(8).items_center()
        .child(div().flex_none().text_size(15).font_semibold().text_color(t.foreground).child("Open Markdown"))
        .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(this.root)))
      .child(h_flex().h(36).flex_none().px(10).gap(8).items_center().rounded(9).border_1().border_color(t.accent).bg(t.background)
        .child(Input.new(this.input).flex_1().h_full().text_size(12.8).text_color(t.foreground)))
      .child(v_flex().id("mdf-list").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.scroll)
        .children(this.results.map((path, index) => this.renderRow(t, path, index))))
      .child(this.renderStatus(t));
  }
}
