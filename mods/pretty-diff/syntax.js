// A small per-line highlighter: keywords, strings, comments, numbers, types and calls.
// Herdr's EditorState can't tint diff lines, so the diff draws rows itself and colors tokens here.

const JS_KEYWORDS = "abstract as async await break case catch class const continue debugger declare default delete do else enum export extends false finally for from function get if implements import in infer instanceof interface keyof let namespace new null of private protected public readonly return satisfies set static super switch this throw true try type typeof undefined var void while with yield";
const RUST_KEYWORDS = "as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while";
const GO_KEYWORDS = "break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var nil true false";
const PYTHON_KEYWORDS = "and as assert async await break class continue def del elif else except False finally for from global if import in is lambda None nonlocal not or pass raise return True try while with yield self";
const SHELL_KEYWORDS = "if then else elif fi for while until do done case esac function in return local export set unset echo exit readonly shift";
const GRAPHQL_KEYWORDS = "query mutation subscription fragment on type input enum interface union scalar schema extend implements directive true false null";
const HCL_KEYWORDS = "resource data variable output locals module provider terraform true false null for in if";
const PRISMA_KEYWORDS = "model enum datasource generator type true false";
const LITERAL_KEYWORDS = "true false null";

const words = (list) => new Set(list.split(" "));

const LANGUAGES_BY_NAME = {
  js: { line: "//", block: true, quotes: "'\"`", keywords: words(JS_KEYWORDS) },
  rust: { line: "//", block: true, quotes: "\"", keywords: words(RUST_KEYWORDS) },
  go: { line: "//", block: true, quotes: "\"`", keywords: words(GO_KEYWORDS) },
  python: { line: "#", block: false, quotes: "'\"", keywords: words(PYTHON_KEYWORDS) },
  shell: { line: "#", block: false, quotes: "'\"", keywords: words(SHELL_KEYWORDS) },
  graphql: { line: "#", block: false, quotes: "\"", keywords: words(GRAPHQL_KEYWORDS) },
  hcl: { line: "#", block: true, quotes: "\"", keywords: words(HCL_KEYWORDS) },
  prisma: { line: "//", block: false, quotes: "\"", keywords: words(PRISMA_KEYWORDS) },
  css: { line: null, block: true, quotes: "'\"", keywords: new Set() },
  json: { line: null, block: false, quotes: "\"", keywords: words(LITERAL_KEYWORDS) },
  yaml: { line: "#", block: false, quotes: "'\"", keywords: words(LITERAL_KEYWORDS) },
  sql: { line: "--", block: true, quotes: "'\"", keywords: new Set() },
};

const LANGUAGE_NAMES_BY_EXTENSION = {
  ts: "js", tsx: "js", js: "js", jsx: "js", mjs: "js", cjs: "js", mts: "js", cts: "js",
  rs: "rust", go: "go", py: "python",
  sh: "shell", bash: "shell", zsh: "shell", fish: "shell",
  graphql: "graphql", gql: "graphql",
  tf: "hcl", hcl: "hcl", prisma: "prisma",
  css: "css", scss: "css", less: "css",
  json: "json", jsonc: "js", json5: "js",
  yml: "yaml", yaml: "yaml", toml: "yaml",
  sql: "sql",
};

const LANGUAGE_NAMES_BY_FILENAME = { Dockerfile: "shell", Makefile: "shell", ".env": "shell" };

/** The highlighter settings for a path, or null to draw it as plain text. */
export function getLanguageForPath(path) {
  const name = path.split("/").pop() ?? "";
  const byName = LANGUAGE_NAMES_BY_FILENAME[name];
  if (byName) return LANGUAGES_BY_NAME[byName];
  const extension = name.includes(".") ? name.split(".").pop().toLowerCase() : "";
  const languageName = LANGUAGE_NAMES_BY_EXTENSION[extension];
  return languageName ? LANGUAGES_BY_NAME[languageName] : null;
}

const IDENTIFIER_START = /[A-Za-z_$]/;
const IDENTIFIER = /^[\w$]+/;
const NUMBER = /^(?:0x[\da-fA-F_]+|\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?n?)/;

function findClosingQuote(text, from, quote) {
  for (let i = from; i < text.length; i++) {
    if (text[i] === "\\") { i++; continue; }
    if (text[i] === quote) return i;
  }
  return -1;
}

function lineCommentStartsAt(text, index, language) {
  if (!language.line || !text.startsWith(language.line, index)) return false;
  // `#` only opens a comment at the start or after whitespace: not `$#` or `a#b`.
  return language.line !== "#" || index === 0 || /\s/.test(text[index - 1]);
}

/**
 * Splits one line into colored runs: { kind, text }.
 * `state` carries an open block comment or template string into the next line.
 */
export function tokenizeLineForLanguage(text, language, state) {
  const runs = [];
  const push = (kind, piece) => {
    if (!piece) return;
    const last = runs[runs.length - 1];
    if (last && (last.kind === kind || (kind === "plain" && /^\s+$/.test(piece) && last.kind !== "comment" && last.kind !== "string"))) last.text += piece;
    else runs.push({ kind, text: piece });
  };
  if (!language) { push("plain", text); return runs; }
  let i = 0;
  while (i < text.length) {
    if (state.inBlockComment) {
      const end = text.indexOf("*/", i);
      if (end < 0) { push("comment", text.slice(i)); return runs; }
      push("comment", text.slice(i, end + 2)); i = end + 2; state.inBlockComment = false; continue;
    }
    if (state.inTemplate) {
      const end = findClosingQuote(text, i, "`");
      if (end < 0) { push("string", text.slice(i)); return runs; }
      push("string", text.slice(i, end + 1)); i = end + 1; state.inTemplate = false; continue;
    }
    const character = text[i];
    if (lineCommentStartsAt(text, i, language)) { push("comment", text.slice(i)); return runs; }
    if (language.block && text.startsWith("/*", i)) {
      const end = text.indexOf("*/", i + 2);
      if (end < 0) { push("comment", text.slice(i)); state.inBlockComment = true; return runs; }
      push("comment", text.slice(i, end + 2)); i = end + 2; continue;
    }
    if (language.quotes.includes(character)) {
      const end = findClosingQuote(text, i + 1, character);
      if (end < 0) { push("string", text.slice(i)); if (character === "`") state.inTemplate = true; return runs; }
      push("string", text.slice(i, end + 1)); i = end + 1; continue;
    }
    const previous = text[i - 1] ?? "";
    if (/\d/.test(character) && !/[\w$]/.test(previous)) {
      const number = NUMBER.exec(text.slice(i))?.[0] ?? character;
      push("number", number); i += number.length; continue;
    }
    if (IDENTIFIER_START.test(character)) {
      const word = IDENTIFIER.exec(text.slice(i))[0];
      push(classifyWord(word, text[i + word.length], language), word); i += word.length; continue;
    }
    push("plain", character); i++;
  }
  return runs;
}

function classifyWord(word, nextCharacter, language) {
  if (language.keywords.has(word)) return "keyword";
  if (nextCharacter === "(") return "function";
  if (/^[A-Z][a-z0-9]/.test(word)) return "type";
  return "plain";
}
