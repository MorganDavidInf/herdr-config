import { exec } from "herdr";

// What the pane shows ("view") → what git compares ("resolved").
//
// Views, as `git pretty-diff` and the dropdown write them:
//   { kind: "working" }                         uncommitted changes, with untracked files
//   { kind: "commit", rev }                     one commit, against its first parent
//   { kind: "branch", branch?, base? }          what a branch changed since it left base
//                                               (default: current branch, origin/main)
//   { kind: "compare", a, b }                   two refs as they are
//   { kind: "files", old, new }                 two files (absolute paths)
//
// Resolved: { title, subtitle, base, head, untracked } where head null means the working tree.

const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false"];
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const RECENT_COMMIT_COUNT = 15;

export const ViewKinds = { WORKING: "working", COMMIT: "commit", BRANCH: "branch", COMPARE: "compare", FILES: "files" };

async function runGitInRoot(root, args, okCodes = [0]) {
  const result = await exec("git", [...READ, ...args], { cwd: root });
  if (!okCodes.includes(result.code)) throw new Error((result.stderr || result.stdout || `git exited ${result.code}`).trim());
  return result.stdout.trim();
}

async function tryGitInRoot(root, args) {
  const result = await exec("git", [...READ, ...args], { cwd: root });
  return result.code === 0 ? result.stdout.trim() : null;
}

async function resolveCommitSha(root, rev) {
  const sha = await tryGitInRoot(root, ["rev-parse", "--verify", "--quiet", `${rev}^{commit}`]);
  if (!sha) throw new Error(`Not a commit: ${rev}`);
  return sha;
}

const shortenSha = (sha) => sha.slice(0, 10);

/** The repository root for a folder, or null outside a repository. */
export function findRepositoryRootForFolder(folder) {
  return tryGitInRoot(folder, ["rev-parse", "--show-toplevel"]);
}

/** origin/main when it exists: it is fetched more often than a local main. */
async function findDefaultBaseRef(root) {
  return (await tryGitInRoot(root, ["rev-parse", "--verify", "--quiet", "origin/main"])) ? "origin/main" : "main";
}

async function resolveWorkingView(root) {
  const head = await tryGitInRoot(root, ["rev-parse", "--verify", "--quiet", "HEAD"]);
  const branch = await tryGitInRoot(root, ["branch", "--show-current"]);
  return {
    title: "Uncommitted changes",
    subtitle: `${branch || "detached HEAD"} · against ${head ? shortenSha(head) : "empty tree"}`,
    base: head ?? EMPTY_TREE, head: null, untracked: true,
  };
}

async function resolveCommitView(root, view) {
  const sha = await resolveCommitSha(root, view.rev ?? "HEAD");
  const parent = (await tryGitInRoot(root, ["rev-parse", "--verify", "--quiet", `${sha}^1`])) ?? EMPTY_TREE;
  const [subject, byline, parents] = (await runGitInRoot(root, ["log", "-1", "--format=%s%x00%an · %ar%x00%p", sha])).split("\0");
  const mergeNote = parents.split(" ").length > 1 ? " · merge, against first parent" : "";
  return { title: subject, subtitle: `${shortenSha(sha)} · ${byline}${mergeNote}`, base: parent, head: sha, untracked: false };
}

async function resolveBranchView(root, view) {
  const current = await tryGitInRoot(root, ["branch", "--show-current"]);
  const branch = view.branch || current || "HEAD";
  const baseRef = view.base || (await findDefaultBaseRef(root));
  const tip = await resolveCommitSha(root, branch);
  const mergeBase = await tryGitInRoot(root, ["merge-base", await resolveCommitSha(root, baseRef), tip]);
  if (!mergeBase) throw new Error(`${branch} and ${baseRef} share no history`);
  const commits = await runGitInRoot(root, ["rev-list", "--count", `${mergeBase}..${tip}`]);
  const checkedOut = branch === current || branch === "HEAD";
  const subtitle = `against ${baseRef} · ${commits} commits since ${shortenSha(mergeBase)}${checkedOut ? " · includes uncommitted" : ""}`;
  return { title: branch, subtitle, base: mergeBase, head: checkedOut ? null : tip, untracked: checkedOut };
}

async function resolveCompareView(root, view) {
  const [a, b] = await Promise.all([resolveCommitSha(root, view.a), resolveCommitSha(root, view.b)]);
  return { title: `${view.a} → ${view.b}`, subtitle: `${shortenSha(a)} → ${shortenSha(b)}`, base: a, head: b, untracked: false };
}

function resolveFilesView(view) {
  return { title: `${view.old.split("/").pop()} → ${view.new.split("/").pop()}`, subtitle: `${view.old} → ${view.new}`, base: null, head: null, untracked: false };
}

export function resolveViewInRepository(root, view) {
  switch (view.kind) {
    case ViewKinds.COMMIT: return resolveCommitView(root, view);
    case ViewKinds.BRANCH: return resolveBranchView(root, view);
    case ViewKinds.COMPARE: return resolveCompareView(root, view);
    case ViewKinds.FILES: return Promise.resolve(resolveFilesView(view));
    default: return resolveWorkingView(root);
  }
}


/** Dropdown entries: uncommitted, this branch, then the latest commits on HEAD. */
export async function listViewChoicesForRepository(root) {
  const log = await tryGitInRoot(root, ["log", `-${RECENT_COMMIT_COUNT}`, "--format=%H%x00%s%x00%ar"]);
  const commits = (log ?? "").split("\n").filter(Boolean).map((line) => {
    const [sha, subject, age] = line.split("\0");
    return { key: `commit:${sha}`, label: subject, detail: `${shortenSha(sha)} · ${age}`, view: { kind: ViewKinds.COMMIT, rev: sha } };
  });
  return [
    { key: "working", label: "Uncommitted changes", detail: "working tree against HEAD", view: { kind: ViewKinds.WORKING } },
    { key: "branch", label: "This branch", detail: `against ${await findDefaultBaseRef(root)}, with uncommitted work`, view: { kind: ViewKinds.BRANCH } },
    ...commits,
  ];
}

/** The dropdown entry a view corresponds to, so the menu can mark it. */
export function getChoiceKeyForView(view) {
  if (view.kind === ViewKinds.COMMIT) return `commit:${view.rev}`;
  if (view.kind === ViewKinds.BRANCH && !view.branch && !view.base) return "branch";
  if (view.kind === ViewKinds.WORKING) return "working";
  return null;
}
