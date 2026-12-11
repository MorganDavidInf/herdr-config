// GitHub PR dashboard: fills the work area in place of the tabs (the layout's
// "work-or-dashboard" stack; the GitHub sidebar section's "Dashboard" button toggles it).
// Sections: my open PRs ready for review, PRs I'm asked to review or have reviewed,
// then my drafts (folded). Click a row to open it. Refreshes every 2 minutes while shown.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, run, theme, layout, window, checking } from "herdr";

const DASHBOARD_STACK_ID = "work-or-dashboard";
const WORK_CHILD_ID = "work";
const REFRESH_EVERY_MS = 120_000;
// Content stays readable on wide screens; borders and the scrollbar still span the pane.
const CONTENT_MAX_WIDTH = 960;

const PULL_REQUEST_FIELDS = `
  number title url isDraft updatedAt reviewDecision
  author { login }
  repository { nameWithOwner }
  commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
  comments { totalCount }
  reviewThreads(first: 100) { nodes { comments { totalCount } } }`;

// One request per search, sent together: GitHub runs the searches of a single query one
// after another (~2.8 s for all four), separately they take as long as the slowest (~1.8 s).
const SEARCHES = {
  mineReady: "draft:false author:@me",
  mineDraft: "draft:true author:@me",
  reviewRequested: "review-requested:@me",
  reviewedByMe: "reviewed-by:@me -author:@me",
};
const searchQuery = (filter) =>
  `query { search(type: ISSUE, first: 50, query: "is:pr is:open archived:false ${filter} sort:updated-desc") { nodes { ... on PullRequest { ${PULL_REQUEST_FIELDS} } } } }`;

// The last results, shown at once on open while fresh ones load.
const CACHE_KEY = "dashboard.searches";

// Conversation comments plus code review comments, like GitHub's own count.
const commentCountOf = (pr) =>
  (pr.comments?.totalCount ?? 0) + (pr.reviewThreads?.nodes ?? []).reduce((sum, thread) => sum + (thread.comments?.totalCount ?? 0), 0);

function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

const isDashboardShown = () => {
  const stack = findNode(layout(), DASHBOARD_STACK_ID);
  return Boolean(stack) && stack.active !== WORK_CHILD_ID;
};

function ageOf(iso, now) {
  const minutes = Math.max(1, Math.round((now - Date.parse(iso)) / 60_000));
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 60 * 24) return `${Math.round(minutes / 60)}h`;
  return `${Math.round(minutes / 60 / 24)}d`;
}

function reviewBadge(pr, t) {
  if (pr.reviewDecision === "APPROVED") return { label: "Approved", color: t.ansi2 };
  if (pr.reviewDecision === "CHANGES_REQUESTED") return { label: "Changes requested", color: t.ansi1 };
  if (pr.reviewDecision === "REVIEW_REQUIRED") return { label: "Review required", color: t.blocked };
  return null;
}

function checksColor(pr, t) {
  const state = pr.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state;
  if (state === "SUCCESS") return t.ansi2;
  if (state === "FAILURE" || state === "ERROR") return t.ansi1;
  if (state === "PENDING" || state === "EXPECTED") return t.blocked;
  return null;
}

// Requested first, then ones I've already reviewed; a PR in both shows once, as requested.
function mergeReviewSections(requested, reviewed) {
  const requestedUrls = new Set(requested.map((pr) => pr.url));
  return [...requested.map((pr) => ({ ...pr, requested: true })), ...reviewed.filter((pr) => !requestedUrls.has(pr.url))];
}

export default class GitHubDashboard extends View {
  init(_props, cx) {
    // search name -> its PRs; a section shows once its searches have arrived.
    this.searches = {};
    try { this.searches = JSON.parse(localStorage.getItem(CACHE_KEY) ?? "{}") ?? {}; } catch {}
    this.error = "";
    this.pendingSearches = 0;
    this.draftsOpen = false;
    this.wasShown = false;
    if (checking()) return;
    // Load when it's opened (a stack switch doesn't tell the hidden child), then keep it fresh.
    cx.timer.every(1000, (cx) => {
      const shown = isDashboardShown();
      if (shown && !this.wasShown) this.refresh(cx);
      this.wasShown = shown;
    });
    cx.timer.every(REFRESH_EVERY_MS, (cx) => {
      if (isDashboardShown() && window()?.visible !== false) this.refresh(cx);
    });
  }

  get loading() {
    return this.pendingSearches > 0;
  }

  refresh(cx) {
    if (this.loading) return;
    this.pendingSearches = Object.keys(SEARCHES).length;
    this.error = "";
    cx.notify();
    for (const [name, filter] of Object.entries(SEARCHES)) {
      cx.spawn(async (cx) => {
        try {
          const r = await exec("gh", ["api", "graphql", "-f", `query=${searchQuery(filter)}`]);
          if (r.code !== 0) this.error = (r.stderr || r.stdout).trim().split("\n")[0] || "gh failed";
          else this.searches = { ...this.searches, [name]: JSON.parse(r.stdout).data.search.nodes };
        } catch (error) {
          this.error = `Couldn't run gh: ${error}`;
        }
        this.pendingSearches -= 1;
        if (!this.loading && !this.error) localStorage.setItem(CACHE_KEY, JSON.stringify(this.searches));
        cx.notify();
      });
    }
  }

  row(pr, t, now, { showAuthor }) {
    const badge = reviewBadge(pr, t);
    const checks = checksColor(pr, t);
    const [, repo] = pr.repository.nameWithOwner.split("/");
    return h_flex()
      .id(`pr-${pr.url}`)
      .flex_none()
      .h(40)
      .px(12)
      .gap(10)
      .items_center()
      .rounded(8)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click(() => exec("open", [pr.url]).catch(() => {}))
      .child(h_flex().w(10).flex_none().justify_center().when(Boolean(checks), (el) => el.child(div().size(8).rounded(4).bg(checks).tooltip("Checks"))))
      .child(div().w(150).flex_none().truncate().text_size(12).text_color(t.dim).child(`${repo} #${pr.number}`))
      .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(pr.title))
      .when(Boolean(pr.requested), (el) => el.child(div().flex_none().px(6).h(18).flex().items_center().rounded(5).bg(t.blocked + "26").text_size(11).font_medium().text_color(t.blocked).child("Review requested")))
      .when(!pr.requested && Boolean(badge), (el) => el.child(div().flex_none().text_size(11.5).text_color(badge.color).child(badge.label)))
      .child(this.commentCount(pr, t))
      .when(showAuthor, (el) => el.child(div().w(120).flex_none().truncate().text_right().text_size(12).text_color(t.muted).child(pr.author?.login ?? "")))
      .child(div().w(36).flex_none().text_right().text_size(12).text_color(t.dim).child(ageOf(pr.updatedAt, now)));
  }

  // Fixed width so the columns after it line up; blank at zero.
  commentCount(pr, t) {
    const count = commentCountOf(pr);
    return h_flex()
      .w(40)
      .flex_none()
      .gap(4)
      .justify_end()
      .items_center()
      .text_size(12)
      .text_color(t.dim)
      .when(count > 0, (el) => el
        .tooltip(`${count} comment${count === 1 ? "" : "s"}`)
        .child(svg("mods/github-dashboard/message-square.svg").size(12))
        .child(String(count)));
  }

  // Each section's PRs, or null while a search it needs hasn't arrived.
  sections() {
    const { mineReady, mineDraft, reviewRequested, reviewedByMe } = this.searches;
    return {
      ready: mineReady ?? null,
      review: reviewRequested && reviewedByMe ? mergeReviewSections(reviewRequested, reviewedByMe) : null,
      drafts: mineDraft ?? null,
    };
  }

  section(id, title, prs, t, now, { showAuthor = false, empty, foldable = false, open = true, onToggle } = {}) {
    return v_flex()
      .flex_none()
      .gap(2)
      .child(
        h_flex()
          .id(`section-${id}`)
          .h(32)
          .px(12)
          .gap(8)
          .items_center()
          .when(foldable, (el) => el.cursor_pointer().on_click((_e, cx) => onToggle(cx)))
          .when(foldable, (el) => el.child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(12).text_color(t.dim)))
          .child(div().font_semibold().text_color(t.foreground).child(title))
          .when(prs !== null, (el) => el.child(div().px(6).h(18).flex().items_center().rounded(9).bg(t.raised).text_size(11).text_color(t.muted).child(String(prs.length)))),
      )
      .when(open && prs === null, (el) => el.child(div().px(12).py(6).text_size(12.5).text_color(t.dim).child("Loading…")))
      .when(open && prs?.length === 0, (el) => el.child(div().px(12).py(6).text_size(12.5).text_color(t.dim).child(empty)))
      .when(open && prs !== null, (el) => el.children(prs.map((pr) => this.row(pr, t, now, { showAuthor }))));
  }

  render(cx) {
    const t = theme();
    const now = Date.now();
    const s = this.sections();
    return v_flex()
      .id("github-dashboard")
      .size_full()
      .min_h(0)
      .bg(t.background)
      .text_size(13)
      .child(
        h_flex()
          .h(52)
          .flex_none()
          .justify_center()
          .border_b(1)
          .border_color(t.border)
          .child(h_flex()
          .w_full()
          .max_w(CONTENT_MAX_WIDTH)
          .h_full()
          .px(24)
          .gap(10)
          .items_center()
          .child(div().text_size(16).font_semibold().text_color(t.foreground).child("Pull requests"))
          .child(div().flex_1())
          .child(
            div()
              .id("dash-refresh")
              .px(8)
              .h(26)
              .flex()
              .items_center()
              .rounded(6)
              .cursor_pointer()
              .text_color(t.muted)
              .hover((st) => st.bg(t.hover).text_color(t.foreground))
              .on_click((_e, cx) => this.refresh(cx))
              .when(this.loading, (el) => el.child(div().frames(["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"], 90)))
              .when(!this.loading, (el) => el.child("↻ Refresh")),
          )
          .child(
            div()
              .id("dash-close")
              .px(8)
              .h(26)
              .flex()
              .items_center()
              .rounded(6)
              .cursor_pointer()
              .border(1)
              .border_color(t.border)
              .text_color(t.muted)
              .hover((st) => st.bg(t.hover).text_color(t.foreground))
              .on_click(() => run("layout.select", { stack: DASHBOARD_STACK_ID, child: WORK_CHILD_ID }))
              .child("Close"),
          )),
      )
      .when(Boolean(this.error), (el) => el.child(div().w_full().max_w(CONTENT_MAX_WIDTH).mx_auto().px(24).py(8).text_color(t.blocked).child(this.error)))
      .child(
          v_flex()
            .id("dash-sections")
            .flex_1()
            .min_h(0)
            .items_center()
            .overflow_y_scrollbar()
            .child(v_flex()
            .w_full()
            .max_w(CONTENT_MAX_WIDTH)
            .px(12)
            .py(12)
            .gap(18)
            .child(this.section("ready", "My PRs ready for review", s.ready, t, now, { empty: "No open PRs ready for review." }))
            .child(this.section("review", "Reviewing", s.review, t, now, { showAuthor: true, empty: "Nothing to review." }))
            .child(this.section("drafts", "My drafts", s.drafts, t, now, {
              empty: "No drafts.",
              foldable: true,
              open: this.draftsOpen,
              onToggle: (cx) => { this.draftsOpen = !this.draftsOpen; cx.notify(); },
            }))),
      );
  }
}
