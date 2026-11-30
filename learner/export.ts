// bun learner/export.ts [--in learner/data/filtered.jsonl] [--out learner/data/dataset]
//
// Export (PLAN.v2 §6, step 3 input): chat-format JSONL for supervised fine-tuning, one example per line:
//   {"messages": [{"role":"system",...}, {"role":"user",...}, {"role":"assistant",...}], "task": "extract"|"relate"}
// The system prompt and user message are exactly what the engine sends (traced), so the student learns the real task.
// Leakage guard: an example whose input contains any sentence from eval/data (the E2 test sets) is dropped, so the
// acceptance numbers measure the student on text it never trained on. ~10% of examples (by input hash) go to val.
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import type { Example } from "./filter";

const VAL_SHARE = 10; // percent
const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** Every string of 6+ words in the eval datasets, normalised. */
export function evalTexts(dir = `${import.meta.dir}/../eval/data`): string[] {
  const out = new Set<string>();
  const walk = (v: unknown) => {
    if (typeof v === "string") {
      // Long fields (whole units) are checked sentence by sentence, so a quoted line is caught too.
      for (const part of v.split(/(?<=[.!?])\s+|\n+/)) {
        const n = norm(part);
        if (n.split(" ").length >= 6) out.add(n);
      }
    } else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") Object.values(v).forEach(walk);
  };
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".json"))) walk(JSON.parse(readFileSync(`${dir}/${f}`, "utf8")));
  return [...out];
}

const hash = (s: string) => Number.parseInt(new Bun.CryptoHasher("sha256").update(s).digest("hex").slice(0, 8), 16);

export function split(examples: Example[], banned: string[]) {
  const train: unknown[] = [], val: unknown[] = [];
  let leaked = 0;
  for (const e of examples) {
    const text = norm(e.user);
    if (banned.some((b) => text.includes(b))) {
      leaked++;
      continue;
    }
    const row = { task: e.role, messages: [{ role: "system", content: e.system }, { role: "user", content: e.user }, { role: "assistant", content: e.assistant }] };
    (hash(e.user) % 100 < VAL_SHARE ? val : train).push(row);
  }
  return { train, val, leaked };
}

if (import.meta.main) {
  const arg = (k: string) => (process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : undefined);
  const input = arg("--in") ?? `${import.meta.dir}/data/filtered.jsonl`;
  const out = arg("--out") ?? input.replace(/filtered[^/]*\.jsonl$/, "dataset");
  const examples: Example[] = (await Bun.file(input).text()).split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const { train, val, leaked } = split(examples, evalTexts());
  mkdirSync(out, { recursive: true });
  const jsonl = (xs: unknown[]) => xs.map((x) => JSON.stringify(x)).join("\n") + (xs.length ? "\n" : "");
  await Bun.write(`${out}/train.jsonl`, jsonl(train));
  await Bun.write(`${out}/val.jsonl`, jsonl(val));
  const count = (xs: any[], t: string) => xs.filter((x) => x.task === t).length;
  const stats = {
    examples: examples.length, dropped_for_eval_overlap: leaked,
    train: { total: train.length, extract: count(train, "extract"), relate: count(train, "relate") },
    val: { total: val.length, extract: count(val, "extract"), relate: count(val, "relate") },
    teacher: [...new Set(examples.map((e) => e.model))], prompts: [...new Set(examples.map((e) => e.promptVersion))],
  };
  await Bun.write(`${out}/stats.json`, JSON.stringify(stats, null, 2));
  console.log(JSON.stringify(stats, null, 2));
  process.exit(0);
}
