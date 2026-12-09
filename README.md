# llm-structured-repair

[![CI](https://github.com/kishore2797/llm-structured-repair/actions/workflows/ci.yml/badge.svg)](https://github.com/kishore2797/llm-structured-repair/actions/workflows/ci.yml)

Zero-dependency **Node.js 24+** deterministic **malformed-LLM-JSON recovery engine** (`repairJson`, `extractJsonBlocks`, `parseOrRepair`) with an explicit `fixesApplied` audit trail.

---

### Architecture

```mermaid
flowchart LR
    Raw["Raw LLM Output\n(prose · ```json fences · truncated)"] --> Strip["extractJsonBlocks / Wrapper Strip"]
    Strip --> Lex["String-Aware Lexer\n• Strip // and /* */ comments\n• Convert single quotes\n• Quote unquoted keys\n• Normalize True/False/None & NaN/Infinity\n• Drop trailing commas"]
    Lex --> Stack["Delimiter Stack Closer\n(close open strings, drop/fill truncated tails, close } / ])"]
    Stack --> Parse["JSON.parse()"]
    Parse --> Out["{ ok, value, repaired, jsonText, fixesApplied[] }"]
```

---

### Quick Start

```js
import { parseOrRepair, repairJson, extractJsonBlocks } from "./src/index.mjs";

const raw = `Sure, here is the result:
\`\`\`json
{
  model: 'gpt-4o-mini',
  ok: True,
  score: NaN,
  items: ['a', 'b',
\`\`\``;

const result = parseOrRepair(raw);
// result.ok === true
// result.repaired === true
// result.value === { model: "gpt-4o-mini", ok: true, score: null, items: ["a", "b"] }
// result.fixesApplied === ["strip-code-fence", "quote-unquoted-keys", ...]
```

### Run Tests (offline, zero dependencies)

```bash
npm test
```

---

*Built by [Kishore K](https://kishore2797.github.io) · [GitHub](https://github.com/kishore2797) · `kishorek1127@gmail.com`*
