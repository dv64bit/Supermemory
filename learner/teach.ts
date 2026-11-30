// bun learner/teach.ts [--corpus learner/data/corpus.jsonl] [--trace learner/data/trace.jsonl] [--limit N]
//
// Teacher pass (PLAN.v2 §6, step 1): dream the corpus through the real engine, with the teacher model on
// LLM_BASE_URL / LLM_MODEL (no paid APIs: a local Ollama model, ideally the strongest the machine can run), and
// record every extract/ground/relate call exactly as the model saw it (LLM_TRACE_FILE, server/src/llm.ts).
// Each person in the corpus gets their own namespace, and their documents are dreamed oldest first, so the relate
// step sees real neighbours: earlier facts to update, duplicate or extend.
// The database (supermem_learner) is fresh each run and kept afterwards: filter.ts reuses its LLM cache.
import { dirname } from "node:path";
import { mkdirSync, rmSync } from "node:fs";
import type { Doc } from "./corpus";
import { learnerDb } from "./lib";

const arg = (k: string) => (process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : undefined);
const corpusFile = arg("--corpus") ?? `${import.meta.dir}/data/corpus.jsonl`;
const traceFile = arg("--trace") ?? `${import.meta.dir}/data/trace.jsonl`;
const limit = Number(arg("--limit") ?? Infinity);

const docs: Doc[] = (await Bun.file(corpusFile).text()).split("\n").filter(Boolean).map((l) => JSON.parse(l)).slice(0, limit);
mkdirSync(dirname(traceFile), { recursive: true });
rmSync(traceFile, { force: true });
process.env.LLM_TRACE_FILE = traceFile;

await learnerDb({ fresh: true });
const { migrate, sql } = await import("../server/src/db");
const { dream } = await import("../server/src/dream");
await migrate();

const started = Date.now();
let failed = 0;
const ns = (person: string) => `learn_${person.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 80)}`;
// Oldest event first across the corpus, like the worker; each person's facts stay in their own namespace.
for (const [i, d] of [...docs].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id)).entries()) {
  await sql`insert into namespaces (id) values (${ns(d.person)}) on conflict do nothing`;
  const [row] = await sql`insert into documents (ns, id, raw, content, status, dreaming_status, doc_date)
    values (${ns(d.person)}, ${d.id}, ${d.content}, ${d.content}, 'done', 'done', ${d.date}) returning pk`;
  await dream(row.pk).catch((e) => (failed++, console.error(`dream ${d.id}:`, (e as Error).message)));
  if ((i + 1) % 10 === 0 || i + 1 === docs.length) console.log(`${i + 1}/${docs.length} documents (${Math.round((Date.now() - started) / 1000)} s)`);
}
const lines = (await Bun.file(traceFile).text().catch(() => "")).split("\n").filter(Boolean).length;
console.log(`teacher: ${process.env.LLM_MODEL ?? "(LLM_MODEL unset)"}; ${docs.length} documents, ${failed} failed; ${lines} calls traced to ${traceFile}`);
await sql.close();
process.exit(0);
