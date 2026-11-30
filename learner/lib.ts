// Shared by the learner scripts: one database (supermem_learner) holds the teacher pass's memories and LLM cache, so
// filter.ts can re-run grounding on cached answers instead of asking the teacher again.
import { freshEvalDb } from "../eval/lib";

// LEARNER_DB overrides it (the tests use their own, so they never wipe a real teacher run).
export const LEARNER_DB = process.env.LEARNER_DB ?? "supermem_learner";

/** Points server/src/db at the learner database (fresh = drop and recreate). Call before importing server modules. */
export async function learnerDb(opts: { fresh: boolean }) {
  if (opts.fresh) return freshEvalDb(LEARNER_DB);
  const url = new URL(process.env.EVAL_DATABASE_URL ?? process.env.TEST_DATABASE_URL ?? "postgres://localhost/postgres");
  url.pathname = `/${LEARNER_DB}`;
  process.env.DATABASE_URL = url.toString();
}

/** Words, lowercased: how two answers' facts are compared. */
export const words = (s: string) => new Set(s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
/** Jaccard overlap of two texts' word sets. */
export function overlap(a: string, b: string) {
  const x = words(a), y = words(b);
  let both = 0;
  for (const w of x) if (y.has(w)) both++;
  return x.size + y.size - both ? both / (x.size + y.size - both) : 1;
}
