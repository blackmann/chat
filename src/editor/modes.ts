import type { StreamParser, StringStream } from "@codemirror/language";

/*
 * Small stream grammars for languages the GPUI app coloured that
 * @codemirror/language-data doesn't carry: Terraform's HCL, Prisma schemas,
 * Zig, Elixir, GraphQL and Makefiles. They colour the same roles the old
 * tree-sitter queries did, by token names CodeMirror maps to highlight tags.
 */

interface Spec {
  keywords: string[];
  types?: string[];
  atoms?: string[];
  /** Words called as functions before `(`. */
  calls?: boolean;
  lineComment?: string[];
  blockComment?: [string, string];
  /** Quote characters that open strings. */
  quotes?: string;
  /** Extra words at the start of a line that name a property (`key =`, `key:`). */
  properties?: RegExp;
  /** A sigil that makes the next word special (`@id`, `:atom`). */
  special?: RegExp;
  /** Words starting with a capital are types. */
  capitalTypes?: boolean;
  /** `${…}` inside strings is code. */
  interpolation?: boolean;
}

interface State {
  /** The closing quote of the string being read, or the block comment's end. */
  inString: string | null;
  inComment: boolean;
}

function simple(spec: Spec): StreamParser<State> {
  const keywords = new Set(spec.keywords);
  const types = new Set(spec.types ?? []);
  const atoms = new Set(spec.atoms ?? ["true", "false", "null"]);
  const quotes = spec.quotes ?? "\"'";

  const readString = (stream: StringStream, state: State) => {
    const close = state.inString!;
    while (!stream.eol()) {
      if (spec.interpolation && stream.match("${", false)) {
        return "string";
      }
      const c = stream.next();
      if (c === "\\") stream.next();
      else if (c === close) {
        state.inString = null;
        break;
      }
    }
    return "string";
  };

  return {
    name: "simple",
    startState: () => ({ inString: null, inComment: false }),
    token(stream, state) {
      if (state.inComment) {
        const end = spec.blockComment![1];
        if (stream.skipTo(end)) {
          stream.pos += end.length;
          state.inComment = false;
        } else stream.skipToEnd();
        return "comment";
      }
      if (state.inString) {
        if (spec.interpolation && stream.match("${")) {
          // The interpolation's code, up to its brace.
          stream.skipTo("}");
          stream.next();
          return "variableName.special";
        }
        return readString(stream, state);
      }
      if (stream.eatSpace()) return null;
      for (const start of spec.lineComment ?? []) {
        if (stream.match(start)) {
          stream.skipToEnd();
          return "comment";
        }
      }
      if (spec.blockComment && stream.match(spec.blockComment[0])) {
        state.inComment = true;
        return "comment";
      }
      const c = stream.peek()!;
      if (quotes.includes(c)) {
        stream.next();
        state.inString = c;
        return readString(stream, state);
      }
      if (spec.special && stream.match(spec.special)) return "attributeName";
      if (stream.match(/^-?(0x[\da-f_]+|\d[\d_]*(\.\d[\d_]*)?(e[+-]?\d+)?)/i)) return "number";
      if (stream.match(/^[A-Za-z_][\w$?!]*/)) {
        const word = stream.current();
        if (spec.properties && stream.string.slice(0, stream.start).trim() === "" && spec.properties.test(stream.string.slice(stream.pos))) {
          return keywords.has(word) ? "keyword" : "propertyName";
        }
        if (keywords.has(word)) return "keyword";
        if (atoms.has(word)) return "atom";
        if (types.has(word) || (spec.capitalTypes && /^[A-Z]/.test(word))) return "typeName";
        if (spec.calls && stream.match(/^\s*\(/, false)) return "variableName.function";
        return "variableName";
      }
      if (stream.match(/^[-+*/%=<>!&|^~?:.]+/)) return "operator";
      stream.next();
      return "punctuation";
    },
    languageData: {
      commentTokens: {
        ...(spec.lineComment ? { line: spec.lineComment[0] } : {}),
        ...(spec.blockComment ? { block: { open: spec.blockComment[0], close: spec.blockComment[1] } } : {}),
      },
    },
  };
}

export const hcl = simple({
  keywords: ["resource", "data", "variable", "output", "locals", "module", "provider", "terraform", "for", "in", "if", "else", "endif", "endfor", "dynamic", "content", "moved", "import", "check", "job", "group", "task"],
  types: ["string", "number", "bool", "list", "map", "set", "object", "tuple", "any"],
  lineComment: ["#", "//"],
  blockComment: ["/*", "*/"],
  quotes: '"',
  calls: true,
  properties: /^\s*=(?!=)/,
  interpolation: true,
});

export const prisma = simple({
  keywords: ["model", "enum", "datasource", "generator", "type", "view"],
  types: ["String", "Int", "BigInt", "Float", "Decimal", "Boolean", "DateTime", "Json", "Bytes", "Unsupported"],
  lineComment: ["//"],
  quotes: '"',
  calls: true,
  special: /^@@?[\w.]*/,
  capitalTypes: true,
  properties: /^\s*(=|\s+[A-Z]\w*[?[\]]*(\s|$))/,
});

export const zig = simple({
  keywords: ["addrspace", "align", "allowzero", "and", "anyframe", "anytype", "asm", "async", "await", "break", "callconv", "catch", "comptime", "const", "continue", "defer", "else", "enum", "errdefer", "error", "export", "extern", "fn", "for", "if", "inline", "linksection", "noalias", "noinline", "nosuspend", "opaque", "or", "orelse", "packed", "pub", "resume", "return", "struct", "suspend", "switch", "test", "threadlocal", "try", "union", "unreachable", "usingnamespace", "var", "volatile", "while"],
  types: ["i8", "u8", "i16", "u16", "i32", "u32", "i64", "u64", "i128", "u128", "isize", "usize", "f16", "f32", "f64", "f128", "bool", "void", "noreturn", "type", "anyerror", "anyopaque", "comptime_int", "comptime_float"],
  atoms: ["true", "false", "null", "undefined"],
  lineComment: ["//"],
  quotes: "\"'",
  calls: true,
  special: /^@\w+/,
  capitalTypes: true,
});

export const elixir = simple({
  keywords: ["def", "defp", "defmodule", "defmacro", "defmacrop", "defstruct", "defprotocol", "defimpl", "defguard", "defdelegate", "defexception", "do", "end", "fn", "case", "cond", "if", "unless", "else", "with", "for", "receive", "after", "try", "catch", "rescue", "raise", "when", "and", "or", "not", "in", "import", "alias", "require", "use", "quote", "unquote"],
  atoms: ["true", "false", "nil"],
  lineComment: ["#"],
  quotes: "\"'",
  calls: true,
  special: /^(:[a-z_]\w*[?!]?|@\w+)/,
  capitalTypes: true,
  interpolation: false,
});

export const graphql = simple({
  keywords: ["query", "mutation", "subscription", "fragment", "on", "type", "interface", "union", "enum", "input", "scalar", "schema", "extend", "implements", "directive", "repeatable"],
  types: ["Int", "Float", "String", "Boolean", "ID"],
  lineComment: ["#"],
  quotes: '"',
  special: /^(@\w+|\$\w+)/,
  capitalTypes: true,
  properties: /^\s*[:(]/,
});

export const makefile = simple({
  keywords: ["ifeq", "ifneq", "ifdef", "ifndef", "else", "endif", "include", "-include", "define", "endef", "export", "unexport", "override", "vpath", ".PHONY"],
  lineComment: ["#"],
  quotes: "\"'",
  special: /^\$[@<^?*%+|]|^\$\([\w.]+\)|^\$\{[\w.]+\}/,
  properties: /^\s*([:?+]?=|:(?!=))/,
});
