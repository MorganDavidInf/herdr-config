// Cmd-click on a text file path in a terminal: open it in Zed at its line and column.
// Without this, macOS picks the app by extension (`.ts` opens in VLC as a video).
// Binary files and directories pass to the next handler, then to the system opener.

import { exec } from "herdr";

async function isTextFile(path) {
  const encoding = await exec("file", ["-b", "--mime-encoding", path]).catch(() => null);
  if (!encoding || encoding.code !== 0) return false;
  if (encoding.stdout.trim() !== "binary") return true;
  // `file` reports empty files as binary.
  const empty = await exec("sh", ["-c", '[ -f "$1" ] && [ ! -s "$1" ]', "sh", path]).catch(() => null);
  return empty?.code === 0;
}

function getZedTargetWithLineAndColumn({ path, line, column }) {
  if (!line) return path;
  return column ? `${path}:${line}:${column}` : `${path}:${line}`;
}

export async function handleLink({ link, source }) {
  // Remote terminals have no local path to read.
  if (link.kind !== "file" || !link.path || source.machine) return "pass";
  if (!(await isTextFile(link.path))) return "pass";
  const result = await exec("zed", ["-e", getZedTargetWithLineAndColumn(link)]).catch(() => null);
  return result?.code === 0 ? "handled" : "pass";
}
