// bun learner/accept.ts --teacher <e2-relation run> --student <e2-relation run> [--teacher-extraction <run> --student-extraction <run>]
//
// Acceptance (PLAN.v2 §6, step 5): the student replaces the teacher for extract/relate only if, on the E2 sets (which
// export.ts kept out of training):
//   - relation accuracy >= 95% of the teacher's, and its false-UPDATE rate is no higher;
//   - (if extraction runs are given) extraction F1 >= 95% of the teacher's, and its forbidden-fact rate is no higher;
//   - each run finishes faster than the teacher's (PLAN: "at much lower latency"; the ratio is reported).
// Runs are eval/runs/<id>.json files (or bare ids). Exits 1 when any check fails.
import { ROOT } from "../eval/lib";

type RunFile = { id: string; name: string; durationMs: number; metrics: Record<string, number>; config: Record<string, unknown> };
export type Check = { check: string; teacher: number; student: number; need: string; ok: boolean };

const SHARE = 0.95;

export function checks(t: RunFile, s: RunFile): Check[] {
  const out: Check[] = [];
  const atLeast = (m: string) => out.push({ check: m, teacher: t.metrics[m], student: s.metrics[m], need: `>= ${SHARE} x teacher`, ok: s.metrics[m] >= SHARE * t.metrics[m] });
  const atMost = (m: string) => out.push({ check: m, teacher: t.metrics[m], student: s.metrics[m], need: "<= teacher", ok: s.metrics[m] <= t.metrics[m] });
  if (t.name !== s.name) throw new Error(`comparing a ${t.name} run with a ${s.name} run`);
  if (t.name === "relation") (atLeast("accuracy"), atMost("false_update_rate"));
  else if (t.name === "extraction") (atLeast("f1"), atMost("forbidden_hit_rate"));
  else throw new Error(`no acceptance rule for ${t.name} runs`);
  out.push({ check: `${t.name} duration (ms)`, teacher: t.durationMs, student: s.durationMs, need: "< teacher", ok: s.durationMs < t.durationMs });
  return out;
}

const load = async (ref: string): Promise<RunFile> => {
  const path = ref.endsWith(".json") ? ref : `${ROOT}/eval/runs/${ref}.json`;
  return Bun.file(path).json();
};

if (import.meta.main) {
  const arg = (k: string) => (process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : undefined);
  const pairs = [[arg("--teacher"), arg("--student")], [arg("--teacher-extraction"), arg("--student-extraction")]].filter(([a, b]) => a && b);
  if (!pairs.length) throw new Error("usage: --teacher <relation run> --student <relation run> [--teacher-extraction <run> --student-extraction <run>]");
  const all: Check[] = [];
  for (const [a, b] of pairs) {
    const [t, s] = await Promise.all([load(a!), load(b!)]);
    const model = (r: RunFile) => (r.name === "relation" ? r.config.relate_model : r.config.extract_model) ?? "?";
    console.log(`${t.name}: teacher ${t.id} (${model(t)}) vs student ${s.id} (${model(s)})`);
    all.push(...checks(t, s));
  }
  const n = (v: number) => (Number.isInteger(v) ? String(v) : v.toFixed(3));
  console.log("| check | teacher | student | need | |\n|---|---|---|---|---|");
  for (const c of all) console.log(`| ${c.check} | ${n(c.teacher)} | ${n(c.student)} | ${c.need} | ${c.ok ? "ok" : "FAIL"} |`);
  const pass = all.every((c) => c.ok);
  console.log(pass ? "\nACCEPT: route extract/relate to the student." : "\nREJECT: keep the teacher.");
  process.exit(pass ? 0 : 1);
}
