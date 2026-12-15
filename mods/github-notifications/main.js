// Sidebar list of recent GitHub notifications, read and unread (`gh api notifications?all=true`).
// Unread ones carry a dot; a click opens it on github.com and marks it read there (the dot goes,
// the row stays). Right-click: Mark read, Mark all read. Refreshes every minute while the window is visible.

import { View, div } from "gpui-kit";
import { v_flex, h_flex, Popover } from "gpui-base";
import { exec, theme, window, checking, layout, run } from "herdr";

const REFRESH_EVERY_MS = 60_000;

// The PR dashboard (github-dashboard) is the other child of the layout's work-area stack.
const DASHBOARD_STACK_ID = "work-or-dashboard";

function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

function toggleDashboard() {
  const stack = findNode(layout(), DASHBOARD_STACK_ID);
  if (!stack) return;
  run("layout.select", { stack: DASHBOARD_STACK_ID, child: stack.active === "github-dashboard" ? "work" : "github-dashboard" });
}
const NOTIFICATIONS_SHOWN = 50;

const NOTIFICATION_FIELDS_JQ =
  ".[] | {id, unread, reason, updated_at, title: .subject.title, type: .subject.type, url: .subject.url, comment: .subject.latest_comment_url, repo: .repository.full_name, repoUrl: .repository.html_url}";

// API URL -> the page on github.com, at the latest comment when there is one.
function webUrlForNotification(n) {
  if (!n.url) return n.type === "CheckSuite" ? `${n.repoUrl}/actions` : n.repoUrl;
  if (n.type === "Release") return `${n.repoUrl}/releases`;
  const page = n.url.replace("https://api.github.com/repos/", "https://github.com/").replace("/pulls/", "/pull/").replace("/commits/", "/commit/");
  const issueComment = /\/issues\/comments\/(\d+)$/.exec(n.comment ?? "")?.[1];
  if (issueComment) return `${page}#issuecomment-${issueComment}`;
  const reviewComment = /\/pulls\/comments\/(\d+)$/.exec(n.comment ?? "")?.[1];
  if (reviewComment) return `${page}#discussion_r${reviewComment}`;
  return page;
}

const parseNotificationLines = (stdout) => stdout.split("\n").filter(Boolean).map((line) => JSON.parse(line));

const numberOf =(n) => /\/(\d+)$/.exec(n.url ?? "")?.[1];

function ageOf(iso, now) {
  const minutes = Math.max(1, Math.round((now - Date.parse(iso)) / 60_000));
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 60 * 24) return `${Math.round(minutes / 60)}h`;
  return `${Math.round(minutes / 60 / 24)}d`;
}

const TYPE_LABELS = { PullRequest: "PR", Issue: "Issue", Discussion: "Discussion", Release: "Release", Commit: "Commit", CheckSuite: "CI" };

const REASON_LABELS = { review_requested: "review", comment: "comment", mention: "mention", team_mention: "team mention", author: "yours", assign: "assigned", state_change: "state", ci_activity: "CI", subscribed: "watching" };

function reasonColor(reason, t) {
  if (reason === "review_requested" || reason === "mention" || reason === "assign") return t.blocked;
  if (reason === "comment" || reason === "author") return t.accent;
  return t.dim;
}

export default class GitHubNotifications extends View {
  init(_props, cx) {
    this.notifications = null; // null until the first read
    this.markedReadIds = new Set(); // read from here this session
    this.rowMenuOpenForId = null;
    this.error = "";
    this.loading = false;
    if (checking()) return;
    this.refresh(cx);
    cx.timer.every(REFRESH_EVERY_MS, (cx) => {
      if (window()?.visible !== false) this.refresh(cx);
    });
  }

  refresh(cx) {
    if (this.loading) return;
    this.loading = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        // Every unread one, plus the newest (read or not): old unread ones aren't among the newest.
        const [unread, recent] = await Promise.all([
          exec("gh", ["api", "notifications", "--paginate", "--jq", NOTIFICATION_FIELDS_JQ]),
          exec("gh", ["api", `notifications?all=true&per_page=${NOTIFICATIONS_SHOWN}`, "--jq", NOTIFICATION_FIELDS_JQ]),
        ]);
        const failed = [unread, recent].find((r) => r.code !== 0);
        if (failed) this.error = (failed.stderr || failed.stdout).trim().split("\n")[0] || "gh failed";
        else {
          this.notifications = this.mergeKeepingReadRows([unread.stdout, recent.stdout].flatMap(parseNotificationLines));
          this.error = "";
        }
      } catch (error) {
        this.error = `Couldn't run gh: ${error}`;
      }
      this.loading = false;
      cx.notify();
    });
  }

  // One row per thread, newest first. A row read from here this session stays even once it's
  // too old for the newest page: reading never makes a row vanish.
  mergeKeepingReadRows(fetched) {
    const byId = new Map(fetched.map((n) => [n.id, n]));
    for (const n of this.notifications ?? []) if (this.markedReadIds.has(n.id) && !byId.has(n.id)) byId.set(n.id, { ...n, unread: false });
    return [...byId.values()].sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at));
  }

  openAndMarkRead(n, cx) {
    exec("open", [webUrlForNotification(n)]).catch(() => {});
    this.markRead(n, cx);
  }

  markRead(n, cx) {
    this.markedReadIds.add(n.id);
    if (!n.unread) return;
    n.unread = false; // at once; the next refresh confirms it from GitHub
    cx.notify();
    exec("gh", ["api", "-X", "PATCH", `notifications/threads/${n.id}`]).catch(() => {});
  }

  // Every notification on GitHub up to now, not just the ones listed.
  markAllRead(cx) {
    for (const n of this.notifications ?? []) {
      this.markedReadIds.add(n.id);
      n.unread = false;
    }
    cx.notify();
    exec("gh", ["api", "-X", "PUT", "notifications", "-f", `last_read_at=${new Date().toISOString()}`, "-F", "read=true"]).catch(() => {});
  }

  setRowMenuOpen(n, open, cx) {
    this.rowMenuOpenForId = open ? n.id : null;
    cx.notify();
  }

  // Right-click menu on a row. An item that has nothing to do is dimmed and ignores clicks.
  rowMenu(n, t, anyUnread) {
    const item = (id, label, enabled, onClick) => h_flex()
      .id(id)
      .h(28)
      .px(8)
      .rounded(6)
      .items_center()
      .when(enabled, (el) => el.cursor_pointer().text_color(t.foreground).hover((s) => s.bg(t.hover)).on_click((_e, cx) => {
        this.setRowMenuOpen(n, false, cx);
        onClick(cx);
      }))
      .when(!enabled, (el) => el.text_color(t.dim))
      .child(label);
    return v_flex()
      .w(170)
      .p(4)
      .rounded(8)
      .border_1()
      .border_color(t.border)
      .bg(t.popover)
      .text_size(12.5)
      .child(item(`gh-menu-read-${n.id}`, "Mark read", n.unread, (cx) => this.markRead(n, cx)))
      .child(item(`gh-menu-read-all-${n.id}`, "Mark all read", anyUnread, (cx) => this.markAllRead(cx)));
  }

  rowWithMenu(n, t, now, anyUnread) {
    // A Popover has no box of its own: the wrapper sizes it.
    return v_flex().flex_none().child(Popover.new(`gh-menu-${n.id}`)
      .mouse_button("right")
      .anchor("top_left")
      .open(this.rowMenuOpenForId === n.id)
      .on_open_change((open, cx) => this.setRowMenuOpen(n, open, cx))
      .trigger(this.row(n, t, now))
      .content(this.rowMenu(n, t, anyUnread)));
  }

  // Unread: a dot in the gutter, the title bright and medium. Read: no dot, the title muted.
  // The reason keeps its color only while unread, so read rows recede.
  row(n, t, now) {
    const number = numberOf(n);
    const where = `${n.repo.split("/")[1]}${number ? ` #${number}` : ""}`;
    return h_flex()
      .id(`gh-${n.id}`)
      .flex_none()
      .items_start()
      .pl(4)
      .pr(8)
      .py(6)
      .gap(6)
      .rounded(7)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .when(this.rowMenuOpenForId === n.id, (el) => el.bg(t.hover))
      .tooltip(`${n.repo} · ${TYPE_LABELS[n.type] ?? n.type}\n${n.title}`)
      .on_click((_e, cx) => this.openAndMarkRead(n, cx))
      .child(h_flex().w(10).h(17).flex_none().justify_center().items_center()
        .when(n.unread, (el) => el.child(div().size(7).rounded(4).bg(t.accent))))
      .child(
        v_flex()
          .flex_1()
          .min_w(0)
          .gap(2)
          .child(div().truncate().text_color(n.unread ? t.foreground : t.muted).when(n.unread, (el) => el.font_medium()).child(n.title))
          .child(
            h_flex()
              .gap(5)
              .text_size(11)
              .text_color(t.dim)
              .child(div().flex_none().px(4).rounded(3).border(1).border_color(t.border).text_size(10).child(TYPE_LABELS[n.type] ?? n.type))
              .child(div().flex_1().min_w(0).truncate().child(where))
              .child(div().flex_none().text_color(n.unread ? reasonColor(n.reason, t) : t.dim).child(REASON_LABELS[n.reason] ?? n.reason))
              .child(div().flex_none().child(ageOf(n.updated_at, now))),
          ),
      );
  }

  // "Dashboard": highlighted while the dashboard fills the work area.
  dashboardToggle(t) {
    const open = findNode(layout(), DASHBOARD_STACK_ID)?.active === "github-dashboard";
    return div()
      .id("gh-dashboard-toggle")
      .px(6)
      .h(18)
      .flex()
      .items_center()
      .rounded(5)
      .cursor_pointer()
      .text_size(11)
      .when(open, (el) => el.bg(t.accent).text_color(t.accent_foreground))
      .when(!open, (el) => el.border(1).border_color(t.border).text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)))
      .tooltip(open ? "Back to terminals" : "Open the PR dashboard")
      .on_click(() => toggleDashboard())
      .child("Dashboard");
  }

  render(cx) {
    const t = theme();
    const now = Date.now();
    const list = this.notifications ?? [];
    const unreadCount = list.filter((n) => n.unread).length;
    return v_flex()
      .size_full()
      .min_h(0)
      .bg(t.chrome)
      .border_t(1)
      .border_color(t.border)
      .text_size(12.5)
      .child(
        h_flex()
          .px(16)
          .h(41)
          .pt(14)
          .pb(5)
          .flex_none()
          .items_center()
          .gap(6)
          .child(div().text_size(11.5).font_medium().text_color(t.dim).child("GitHub"))
          .when(unreadCount > 0, (el) => el.child(div().px(5).h(16).flex().items_center().rounded(8).bg(t.accent).text_size(10.5).font_semibold().text_color(t.accent_foreground).tooltip(`${unreadCount} unread`).child(String(unreadCount))))
          .child(div().flex_1())
          .when(Boolean(findNode(layout(), DASHBOARD_STACK_ID)), (el) => el.child(this.dashboardToggle(t)))
          .child(
            div()
              .id("gh-refresh")
              .text_size(12)
              .text_color(t.dim)
              .cursor_pointer()
              .hover((s) => s.text_color(t.foreground))
              .tooltip("Refresh")
              .on_click((_e, cx) => this.refresh(cx))
              .when(this.loading, (el) => el.child(div().frames(["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"], 90)))
              .when(!this.loading, (el) => el.child("↻")),
          ),
      )
      .when(Boolean(this.error), (el) => el.child(div().px(16).pb(6).text_size(11.5).text_color(t.blocked).child(this.error)))
      .when(this.notifications !== null && list.length === 0 && !this.error, (el) => el.child(div().px(16).text_size(12).text_color(t.dim).child("No notifications.")))
      .child(v_flex().id("gh-list").flex_1().min_h(0).px(8).overflow_y_scrollbar().children(list.map((n) => this.rowWithMenu(n, t, now, unreadCount > 0))));
  }
}
