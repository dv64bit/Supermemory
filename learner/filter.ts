// bun learner/filter.ts [--trace learner/data/trace.jsonl] [--out learner/data/filtered.jsonl] [--temperature 0.7]
//
// Filter (PLAN.v2 §6, step 2): keep only teacher labels that hold up.
//  - extract: the teacher's candidates go through the engine's own grounding (D2: quote in the source, not the
//    assistant's words, dates resolved, the LLM support check from the teacher run's cache). What grounding rejects is
//    taken out of the target, so the student learns not to say it. Grounding also rewrites relative dates, so the
//    target has them resolved.
//  - self-consistency: the same call is sampled once more at a higher temperature. An example is kept only if every
//    surviving candidate (extract) or every decision (relate: op and target) appears in the second sample too; an empty
//    answer counts only if the second one is empty as well. Disagreement means the teacher isn't sure: the example goes.
// Only extract and relate become training data (the student's two tasks); other traced calls are skipped.
import type { Candidate, Unit } from "../server/src/extractor";
import type { TraceRecord } from "../server/src/llm";
import { learnerDb, overlap } from "./lib";

export type Example = { role: "extract" | "relate"; system: string; user: string; assistant: string; model: string; promptVersion: string };
type Decision = { i: number; op: string; target: number | null };

const SAME_FACT = 0.6; // word overlap at which two candidates from different samples state the same fact

/** The teacher answering the identical request again, with some randomness and no cache. */
export async function resample(rec: TraceRecord, temperature: number): Promise<unknown | null> {
  const base = process.env.LLM_BASE_URL ?? "http://localhost:11434/v1";
  try {
    const res = await fetch(`${base}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-llm-role": rec.role, ...(process.env.LLM_API_KEY && { authorization: `Bearer ${process.env.LLM_API_KEY}` }) },
      body: JSON.stringify({
        model: rec.model, temperature, reasoning_effort: "none",
        messages: [{ role: "system", content: rec.system }, { role: "user", content: rec.user }],
        response_format: { type: "json_schema", json_schema: { name: "out", schema: rec.schema, strict: true } },
      }),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { choices: { message: { content: string } }[] };
    return JSON.parse((body.choices?.[0]?.message?.content ?? "").replace(/<think>[\s\S]*?<\/think>/g, "").trim());
  } catch {
    return null;
  }
}

export async function filterExtract(rec: TraceRecord, second: unknown | null): Promise<{ keep: Example | null; why: string }> {
  const { ground } = await import("../server/src/grounder");
  const input = JSON.parse(rec.user) as { documentDate: string; supportingContext: string | null; context: string | null; content: string };
  const unit: Unit = { content: input.content, context: input.context, documentDate: new Date(input.documentDate), supportingContext: input.supportingContext };
  const first = ((rec.output as { memories?: Candidate[] }).memories ?? []).filter((c) => c.content?.trim());
  const { kept } = first.length ? await ground(unit, first) : { kept: [] as Candidate[] };
  const other = (second as { memories?: Candidate[] } | null)?.memories?.filter((c) => c.content?.trim());
  if (!other) return { keep: null, why: "second sample failed" };
  if (!kept.length && other.length) return { keep: null, why: "disagree: empty vs not" };
  // The second sample's text is compared before grounding's date rewrite, so match on its raw content or quote.
  const agrees = (c: Candidate) => other.some((o) => overlap(c.content, o.content) >= SAME_FACT || (c.quote && o.quote && overlap(c.quote, o.quote) >= 0.8));
  if (!kept.every((c) => agrees(first.find((f) => f.quote === c.quote) ?? c))) return { keep: null, why: "disagree: a fact missing from the second sample" };
  return { keep: { role: "extract", system: rec.system, user: rec.user, assistant: JSON.stringify({ memories: kept }), model: rec.model, promptVersion: rec.promptVersion }, why: kept.length < first.length ? "kept (grounding removed some)" : "kept" };
}

export function filterRelate(rec: TraceRecord, second: unknown | null): { keep: Example | null; why: string } {
  const a = (rec.output as { decisions?: Decision[] }).decisions ?? [];
  const b = (second as { decisions?: Decision[] } | null)?.decisions;
  if (!b) return { keep: null, why: "second sample failed" };
  const key = (d: Decision) => `${d.i}|${d.op}|${d.target ?? "-"}`;
  const bs = new Set(b.map(key));
  if (a.length !== b.length || !a.every((d) => bs.has(key(d)))) return { keep: null, why: "disagree: op or target" };
  return { keep: { role: "relate", system: rec.system, user: rec.user, assistant: JSON.stringify(rec.output), model: rec.model, promptVersion: rec.promptVersion }, why: "kept" };
}

if (import.meta.main) {
  const arg = (k: string) => (process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : undefined);
  const traceFile = arg("--trace") ?? `${import.meta.dir}/data/trace.jsonl`;
  const out = arg("--out") ?? traceFile.replace(/trace[^/]*\.jsonl$/, "filtered.jsonl");
  const temperature = Number(arg("--temperature") ?? 0.7);
  await learnerDb({ fresh: false }); // grounding's LLM check hits the teacher run's cache
  delete process.env.LLM_TRACE_FILE;

  const records: TraceRecord[] = (await Bun.file(traceFile).text()).split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const seen = new Set<string>();
  const kept: Example[] = [];
  const why: Record<string, number> = {};
  for (const rec of records) {
    if (rec.role !== "extract" && rec.role !== "relate") continue;
    const id = `${rec.role}|${rec.user}`;
    if (seen.has(id)) continue; // the same call traced twice (a re-run hitting the cache)
    seen.add(id);
    const second = await resample(rec, temperature);
    const r = rec.role === "extract" ? await filterExtract(rec, second) : filterRelate(rec, second);
    why[`${rec.role}: ${r.why}`] = (why[`${rec.role}: ${r.why}`] ?? 0) + 1;
    if (r.keep) kept.push(r.keep);
  }
  await Bun.write(out, kept.map((e) => JSON.stringify(e)).join("\n") + (kept.length ? "\n" : ""));
  console.log(JSON.stringify(why, null, 1));
  console.log(`kept ${kept.length} of ${seen.size} examples -> ${out}`);
  const { sql } = await import("../server/src/db");
  await sql.close();
  process.exit(0);
}
