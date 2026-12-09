/**
 * Deterministic malformed-LLM-JSON recovery engine.
 *
 * Recovers:
 * - Leading/trailing prose & ```json ... ``` markdown fences (closed or truncated)
 * - Single-line (//) and block (/* ... *\/) comments outside strings
 * - Single-quoted strings ('...')
 * - Unquoted object keys ({ key: "value" })
 * - Python literals (True, False, None) and non-finite numbers (NaN, Infinity, -Infinity)
 * - Trailing commas before } or ]
 * - Truncated strings, dangling colons/commas, and missing closing } / ]
 */

function recordFix(fixes, tag) {
  if (!fixes.includes(tag)) {
    fixes.push(tag);
  }
}

function skipWhitespace(str, idx) {
  let i = idx;
  while (i < str.length && /\s/.test(str[i])) i += 1;
  return i;
}

export function extractJsonBlocks(text) {
  if (typeof text !== "string") return [];
  const blocks = [];

  // 1. Extract closed markdown code fences first
  const closedFenceRe = /```(?:json|jsonc|javascript|js)?\s*\r?\n([\s\S]*?)```/gi;
  for (const match of text.matchAll(closedFenceRe)) {
    const inner = match[1].trim();
    if (inner) blocks.push(inner);
  }
  if (blocks.length > 0) return blocks;

  // 2. Unclosed trailing markdown fence (common when LLM hits max_tokens)
  const openFenceMatch = /```(?:json|jsonc|javascript|js)?\s*\r?\n([\s\S]+)$/i.exec(text);
  if (openFenceMatch) {
    const inner = openFenceMatch[1].trim();
    if (inner) return [inner];
  }

  // 3. Balanced { ... } or [ ... ] spans (including truncated tail if unclosed)
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch !== "{" && ch !== "[") {
      i += 1;
      continue;
    }

    const start = i;
    const stack = [ch === "{" ? "}" : "]"];
    i += 1;
    let inQuote = null;
    while (i < text.length && stack.length > 0) {
      const c = text[i];
      if (inQuote) {
        if (c === "\\") {
          i += 2;
          continue;
        }
        if (c === inQuote) {
          inQuote = null;
        }
        i += 1;
        continue;
      }
      if (c === '"' || c === "'") {
        inQuote = c;
      } else if (c === "{") {
        stack.push("}");
      } else if (c === "[") {
        stack.push("]");
      } else if (c === "}" || c === "]") {
        if (stack[stack.length - 1] === c) {
          stack.pop();
        }
      }
      i += 1;
    }
    blocks.push(text.slice(start, i).trim());
  }

  return blocks;
}

function stripOuterWrapper(input, fixes) {
  let s = input.trim();
  if (!s) return s;

  // Strip ```json ... ``` or unclosed ```json ...
  const closedFence = /^```(?:json|jsonc|javascript|js)?\s*\r?\n([\s\S]*?)\r?\n?```\s*$/i.exec(s);
  if (closedFence) {
    recordFix(fixes, "strip-code-fence");
    s = closedFence[1].trim();
  } else {
    const openFence = /^```(?:json|jsonc|javascript|js)?\s*\r?\n([\s\S]*)$/i.exec(s);
    if (openFence) {
      recordFix(fixes, "strip-code-fence");
      s = openFence[1].trim();
      if (s.endsWith("```")) {
        s = s.slice(0, -3).trim();
      }
    }
  }

  // If leading prose precedes first { or [, extract the JSON region
  const firstObj = s.indexOf("{");
  const firstArr = s.indexOf("[");
  let firstStart = -1;
  if (firstObj !== -1 && firstArr !== -1) firstStart = Math.min(firstObj, firstArr);
  else firstStart = Math.max(firstObj, firstArr);

  if (firstStart > 0) {
    recordFix(fixes, "strip-prose-wrapper");
    if (/```/.test(s)) {
      recordFix(fixes, "strip-code-fence");
    }
    const blocks = extractJsonBlocks(s);
    if (blocks.length > 0) {
      return blocks[0];
    }
    s = s.slice(firstStart);
  } else if (firstStart === 0) {
    // Check for trailing prose after balanced root value
    const blocks = extractJsonBlocks(s);
    if (blocks.length === 1 && blocks[0].length < s.length) {
      recordFix(fixes, "strip-prose-wrapper");
      return blocks[0];
    }
  }

  return s;
}

export function repairJson(rawText) {
  if (typeof rawText !== "string") {
    throw new TypeError("Input must be a string");
  }

  const fixesApplied = [];
  const s = stripOuterWrapper(rawText, fixesApplied);
  if (!s) {
    return { text: "", fixesApplied };
  }

  const out = [];
  const stack = []; // entries: { close: '}' | ']', expectKey: boolean }
  let i = 0;

  function lastSignificantChar() {
    for (let j = out.length - 1; j >= 0; j -= 1) {
      const token = out[j];
      if (!/^\s+$/.test(token)) {
        return token[token.length - 1];
      }
    }
    return "";
  }

  function trimTrailingCommaOrColon() {
    while (out.length > 0 && /^\s+$/.test(out[out.length - 1])) {
      out.pop();
    }
    if (out.length > 0 && out[out.length - 1] === ",") {
      out.pop();
      recordFix(fixesApplied, "remove-trailing-commas");
    } else if (out.length > 0 && out[out.length - 1] === ":") {
      out.push(" null");
      recordFix(fixesApplied, "fill-truncated-value");
    }
    while (out.length > 0 && /^\s+$/.test(out[out.length - 1])) {
      out.pop();
    }
  }

  while (i < s.length) {
    const ch = s[i];

    // Whitespace
    if (/\s/.test(ch)) {
      out.push(ch);
      i += 1;
      continue;
    }

    // Comments outside strings
    if (ch === "/" && s[i + 1] === "/") {
      recordFix(fixesApplied, "strip-comments");
      i += 2;
      while (i < s.length && s[i] !== "\n" && s[i] !== "\r") i += 1;
      continue;
    }
    if (ch === "/" && s[i + 1] === "*") {
      recordFix(fixesApplied, "strip-comments");
      i += 2;
      while (i < s.length && !(s[i] === "*" && s[i + 1] === "/")) i += 1;
      i += 2;
      continue;
    }

    // Double-quoted string
    if (ch === '"') {
      out.push('"');
      i += 1;
      let closed = false;
      while (i < s.length) {
        const c = s[i];
        if (c === "\\") {
          if (i + 1 < s.length) {
            out.push(c, s[i + 1]);
            i += 2;
          } else {
            // Trailing lone backslash before truncation
            i += 1;
          }
          continue;
        }
        if (c === '"') {
          out.push('"');
          i += 1;
          closed = true;
          break;
        }
        if (c === "\n" || c === "\r") {
          out.push(c === "\n" ? "\\n" : "\\r");
          recordFix(fixesApplied, "escape-control-newlines");
          i += 1;
          continue;
        }
        out.push(c);
        i += 1;
      }
      if (!closed) {
        out.push('"');
        recordFix(fixesApplied, "close-unterminated-string");
      }
      continue;
    }

    // Single-quoted string -> convert to double-quoted string
    if (ch === "'") {
      recordFix(fixesApplied, "replace-single-quotes");
      out.push('"');
      i += 1;
      let closed = false;
      while (i < s.length) {
        const c = s[i];
        if (c === "\\") {
          const next = s[i + 1];
          if (next === "'") {
            out.push("'");
            i += 2;
            continue;
          }
          if (next !== undefined) {
            out.push(c, next);
            i += 2;
          } else {
            i += 1;
          }
          continue;
        }
        if (c === "'") {
          out.push('"');
          i += 1;
          closed = true;
          break;
        }
        if (c === '"') {
          out.push('\\"');
          i += 1;
          continue;
        }
        if (c === "\n" || c === "\r") {
          out.push(c === "\n" ? "\\n" : "\\r");
          recordFix(fixesApplied, "escape-control-newlines");
          i += 1;
          continue;
        }
        out.push(c);
        i += 1;
      }
      if (!closed) {
        out.push('"');
        recordFix(fixesApplied, "close-unterminated-string");
      }
      continue;
    }

    // Structural openers
    if (ch === "{") {
      stack.push({ close: "}", expectKey: true });
      out.push("{");
      i += 1;
      continue;
    }
    if (ch === "[") {
      stack.push({ close: "]", expectKey: false });
      out.push("[");
      i += 1;
      continue;
    }

    // Structural closers
    if (ch === "}" || ch === "]") {
      // Remove trailing comma before closer
      while (out.length > 0 && /^\s+$/.test(out[out.length - 1])) {
        out.pop();
      }
      if (out.length > 0 && out[out.length - 1] === ",") {
        out.pop();
        recordFix(fixesApplied, "remove-trailing-commas");
      } else if (out.length > 0 && out[out.length - 1] === ":") {
        out.push(" null");
        recordFix(fixesApplied, "fill-truncated-value");
      }

      if (stack.length > 0) {
        const top = stack[stack.length - 1];
        if (top.close === ch) {
          stack.pop();
          out.push(ch);
        } else {
          // Mismatched closer -> emit expected closer first
          stack.pop();
          out.push(top.close);
          recordFix(fixesApplied, "fix-mismatched-delimiter");
        }
      } else {
        out.push(ch);
      }
      i += 1;
      continue;
    }

    if (ch === ",") {
      if (stack.length > 0 && stack[stack.length - 1].close === "}") {
        stack[stack.length - 1].expectKey = true;
      }
      out.push(",");
      i += 1;
      continue;
    }

    if (ch === ":") {
      if (stack.length > 0 && stack[stack.length - 1].close === "}") {
        stack[stack.length - 1].expectKey = false;
      }
      out.push(":");
      i += 1;
      continue;
    }

    // Signed Infinity / NaN like -Infinity or +Infinity
    if ((ch === "-" || ch === "+") && (s.startsWith("Infinity", i + 1) || s.startsWith("NaN", i + 1))) {
      const match = /^[+-](?:Infinity|NaN)\b/.exec(s.slice(i));
      if (match) {
        recordFix(fixesApplied, "replace-nonfinite-numbers");
        out.push("null");
        i += match[0].length;
        continue;
      }
    }

    // Identifiers: unquoted object keys, Python True/False/None, NaN/Infinity
    if (/[A-Za-z_$]/.test(ch)) {
      const identMatch = /^[A-Za-z_$][A-Za-z0-9_$-]*/.exec(s.slice(i));
      const ident = identMatch[0];
      const afterIdx = skipWhitespace(s, i + ident.length);
      const top = stack[stack.length - 1];
      const isKeyPos =
        top?.close === "}" &&
        top.expectKey &&
        s[afterIdx] === ":";

      if (isKeyPos) {
        recordFix(fixesApplied, "quote-unquoted-keys");
        out.push(JSON.stringify(ident));
        i += ident.length;
        continue;
      }

      if (ident === "True") {
        recordFix(fixesApplied, "normalize-python-literals");
        out.push("true");
        i += ident.length;
        continue;
      }
      if (ident === "False") {
        recordFix(fixesApplied, "normalize-python-literals");
        out.push("false");
        i += ident.length;
        continue;
      }
      if (ident === "None") {
        recordFix(fixesApplied, "normalize-python-literals");
        out.push("null");
        i += ident.length;
        continue;
      }
      if (ident === "NaN" || ident === "Infinity") {
        recordFix(fixesApplied, "replace-nonfinite-numbers");
        out.push("null");
        i += ident.length;
        continue;
      }

      out.push(ident);
      i += ident.length;
      continue;
    }

    // Numbers or other literal characters
    out.push(ch);
    i += 1;
  }

  // Handle truncated trailing key without colon inside object (e.g. `{"a": 1, "b"`)
  if (stack.length > 0) {
    trimTrailingCommaOrColon();
    const last = lastSignificantChar();
    const top = stack[stack.length - 1];
    if (top.close === "}" && top.expectKey && last === '"') {
      // Remove incomplete trailing key with no `: value`
      let k = out.length - 1;
      while (k >= 0 && /^\s+$/.test(out[k])) k -= 1;
      while (k >= 0 && out[k] !== "," && out[k] !== "{") {
        out.pop();
        k -= 1;
      }
      if (out.length > 0 && out[out.length - 1] === ",") {
        out.pop();
      }
      recordFix(fixesApplied, "drop-truncated-key");
    }

    while (stack.length > 0) {
      trimTrailingCommaOrColon();
      const frame = stack.pop();
      out.push(frame.close);
      recordFix(fixesApplied, "close-truncated-delimiters");
    }
  }

  return { text: out.join(""), fixesApplied };
}

export function parseOrRepair(rawText) {
  if (typeof rawText !== "string") {
    return { ok: false, value: null, repaired: false, jsonText: "", fixesApplied: [], error: "Input must be a string" };
  }

  try {
    const value = JSON.parse(rawText);
    return { ok: true, value, repaired: false, jsonText: rawText, fixesApplied: [] };
  } catch {
    // Fall through to deterministic repair
  }

  const { text, fixesApplied } = repairJson(rawText);
  try {
    const value = JSON.parse(text);
    return {
      ok: true,
      value,
      repaired: true,
      jsonText: text,
      fixesApplied,
    };
  } catch (err) {
    return {
      ok: false,
      value: null,
      repaired: false,
      jsonText: text,
      fixesApplied,
      error: err?.message ?? String(err),
    };
  }
}
