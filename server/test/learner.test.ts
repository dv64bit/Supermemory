// Learner-lite pipeline (learner/, PLAN.v2 §6) with the fake LLM as teacher: corpus, trace hook, filter, export,
// acceptance, and the scripts end to end. Training itself needs a GPU and is not tested here.
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { freshDb, startFakeLlm } from "./fake-llm";

// Teacher: each "User:" line that states something becomes a fact quoting it; questions and greetings are skipped.
const userLines = (content: string) =>
  content.split("\n").filter((l) => l.startsWith("User:")).map((l) => l.slice(5).trim()).filter((l) => !l.endsWith("?") && l.length > 20);
let second: "agree" | "differ" = "agree";
const llm = startFakeLlm({
  extract: ({ content }) => userLines(content).map((l) => ({ content: `The user said: ${l}`, kind: "fact", expiresAt: null, quote: l })),
  relate: () => ({ op: second === "agree" ? "ADD" : "UPDATE", target: null }),
});
await freshDb("supermem_test_learner");
const { migrate, sql } = await import("../src/db");
await migrate();
const { call } = await import("../src/llm");
const { synthetic } = await import("../../learner/corpus");
const { filterExtract, filterRelate } = await import("../../learner/filter");
const { split, evalTexts } = await import("../../learner/export");
const { checks } = await import("../../learner/accept");
const tmp = mkdtempSync(`${tmpdir()}/learner-`);
afterAll(() => (llm.stop(true), rmSync(tmp, { recursive: true, force: true })));

test("corpus: deterministic, covers the hard cases, and shares no sentence with the eval sets", () => {
  const a = synthetic(8, 1), b = synthetic(8, 1);
  expect(a).toEqual(b);
  const kinds = new Set(a.flatMap((d) => d.kinds));
  for (const k of ["facts", "preference", "relative-date", "question", "suggestion-accepted", "hypothetical", "hearsay", "update", "note"]) expect(kinds.has(k)).toBe(true);
  const { leaked } = split(a.map((d) => ({ role: "extract", system: "s", user: JSON.stringify({ content: d.content }), assistant: "{}", model: "m", promptVersion: "p" })), evalTexts());
  expect(leaked).toBe(0);
});

test("trace hook: every structured call, cache hits included, is recorded as the model saw it", async () => {
  const file = `${tmp}/trace.jsonl`;
  process.env.LLM_TRACE_FILE = file;
  const schema = { type: "object", additionalProperties: false, required: ["decisions"], properties: { decisions: { type: "array", items: { type: "object" } } } };
  const input = { candidates: [{ i: 0, content: "x", neighbors: [{ j: 0, content: "y" }] }] };
  await call("relate", "relate.v3", input, schema);
  await call("relate", "relate.v3", input, schema); // cache hit
  delete process.env.LLM_TRACE_FILE;
  const lines = readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  expect(lines).toHaveLength(2);
  expect(lines[0]).toMatchObject({ role: "relate", promptName: "relate.v3", user: JSON.stringify(input), output: { decisions: [{ i: 0, op: "ADD" }] } });
  expect(lines[0].system).toStartWith("TASK: relate");
  expect(lines[1].output).toEqual(lines[0].output);
});

const extractRecord = (content: string, memories: any[]) => ({
  role: "extract" as const, promptName: "extract.v2", promptVersion: "extract.v2@x", model: "teacher", system: "TASK: extract", schema: {},
  user: JSON.stringify({ documentDate: "2026-03-10T00:00:00.000Z", supportingContext: null, context: null, content }),
  output: { memories },
});
const cand = (content: string, quote: string) => ({ content, kind: "fact", speaker: "user", subject: null, slot: null, entities: [], validFrom: null, expiresAt: null, sensitivity: "none", confidence: 0.9, quote });

test("filter, extract: grounding removes made-up facts from the target; disagreement drops the example", async () => {
  const content = "User: I moved to Kochi last week for a new job.\n\nAssistant: Congrats! You could try the backwaters.";
  const real = cand("The user moved to Kochi last week", "I moved to Kochi last week");
  const madeUp = cand("The user likes the backwaters", "You could try the backwaters"); // the assistant's words
  const rec = extractRecord(content, [real, madeUp]);

  const kept = await filterExtract(rec, { memories: [cand("The user moved to Kochi recently", "I moved to Kochi last week")] });
  expect(kept.why).toBe("kept (grounding removed some)");
  const target = JSON.parse(kept.keep!.assistant).memories;
  expect(target.map((m: any) => m.content)).toEqual(["The user moved to Kochi in the week of 2026-03-02"]); // dates resolved too

  expect((await filterExtract(rec, { memories: [] })).keep).toBeNull(); // the second sample found nothing
  expect((await filterExtract(rec, null)).why).toBe("second sample failed");
  const empty = extractRecord("User: Morning! How's it going?", []);
  expect((await filterExtract(empty, { memories: [] })).keep?.assistant).toBe(JSON.stringify({ memories: [] })); // "store nothing" is a lesson too
});

test("filter, relate: kept only when both samples agree on every op and target", () => {
  const rec = { role: "relate" as const, promptName: "relate.v3", promptVersion: "relate.v3@x", model: "teacher", system: "s", user: "{}", schema: {},
    output: { decisions: [{ i: 0, op: "UPDATE", target: 2, confidence: 0.9 }, { i: 1, op: "ADD", target: null, confidence: 0.8 }] } };
  expect(filterRelate(rec, { decisions: [{ i: 1, op: "ADD", target: null, confidence: 0.6 }, { i: 0, op: "UPDATE", target: 2, confidence: 0.7 }] }).keep).not.toBeNull();
  expect(filterRelate(rec, { decisions: [{ i: 0, op: "UPDATE", target: 3 }, { i: 1, op: "ADD", target: null }] }).keep).toBeNull();
  expect(filterRelate(rec, { decisions: [{ i: 0, op: "UPDATE", target: 2 }] }).keep).toBeNull();
});

test("export: an example containing an eval sentence is dropped; the rest is chat-format", () => {
  const banned = evalTexts();
  expect(banned.length).toBeGreaterThan(50);
  const ex = (content: string) => ({ role: "extract" as const, system: "sys", user: JSON.stringify({ content }), assistant: "{\"memories\":[]}", model: "m", promptVersion: "p" });
  const evalUnit = JSON.parse(readFileSync(`${import.meta.dir}/../../eval/data/extraction.v1.json`, "utf8")).units[0].content as string;
  const { train, val, leaked } = split([ex(evalUnit), ex("User: I keep a sourdough starter called Bubbles.")], banned);
  expect(leaked).toBe(1);
  expect([...train, ...val]).toEqual([{ task: "extract", messages: [
    { role: "system", content: "sys" }, { role: "user", content: JSON.stringify({ content: "User: I keep a sourdough starter called Bubbles." }) }, { role: "assistant", content: "{\"memories\":[]}" },
  ] }]);
});

test("accept: the student must keep 95% of the teacher's accuracy, no more false updates, and be faster", () => {
  const run = (accuracy: number, fur: number, ms: number) => ({ id: "r", name: "relation", durationMs: ms, config: {}, metrics: { accuracy, false_update_rate: fur } });
  expect(checks(run(0.8, 0.1, 1000), run(0.77, 0.1, 300)).every((c) => c.ok)).toBe(true);
  expect(checks(run(0.8, 0.1, 1000), run(0.75, 0.1, 300)).find((c) => c.check === "accuracy")!.ok).toBe(false);
  expect(checks(run(0.8, 0.1, 1000), run(0.8, 0.2, 300)).find((c) => c.check === "false_update_rate")!.ok).toBe(false);
  expect(checks(run(0.8, 0.1, 1000), run(0.8, 0.1, 1200)).find((c) => c.check.includes("duration"))!.ok).toBe(false);
});

test("the scripts end to end: corpus -> teach -> filter -> export", async () => {
  const dir = `${tmp}/run`;
  const env = { ...process.env, LLM_BASE_URL: process.env.LLM_BASE_URL!, LLM_MODEL: "fake-teacher", LEARNER_DB: "supermem_test_learner_run" };
  // Async: the fake teacher runs in this process, so a blocking spawn would deadlock against it.
  const sh = async (args: string[]) => {
    const p = Bun.spawn(["bun", ...args], { cwd: `${import.meta.dir}/../..`, env, stdout: "pipe", stderr: "pipe" });
    const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    if (code !== 0) throw new Error(`${args.join(" ")}: ${err.slice(-800)}`);
    return out;
  };
  await sh(["learner/corpus.ts", "--people", "3", "--out", `${dir}/corpus.jsonl`]);
  expect(await sh(["learner/teach.ts", "--corpus", `${dir}/corpus.jsonl`, "--trace", `${dir}/trace.jsonl`])).toContain("0 failed");
  second = "agree";
  expect(await sh(["learner/filter.ts", "--trace", `${dir}/trace.jsonl`])).toMatch(/kept \d+ of \d+ examples/);
  const stats = JSON.parse((await sh(["learner/export.ts", "--in", `${dir}/filtered.jsonl`])).slice(0, -1));
  expect(stats.train.extract + stats.val.extract).toBeGreaterThan(5);
  expect(stats.train.relate + stats.val.relate).toBeGreaterThan(0);
  expect(stats.teacher).toEqual(["fake-teacher"]);
  const first = JSON.parse(readFileSync(`${dir}/dataset/train.jsonl`, "utf8").split("\n")[0]);
  expect(first.messages.map((m: any) => m.role)).toEqual(["system", "user", "assistant"]);
  expect(existsSync(`${dir}/dataset/val.jsonl`)).toBe(true);
}, 180_000);
