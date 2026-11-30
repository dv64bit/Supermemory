// bun learner/corpus.ts [--people N] [--seed S] [--out file]        synthetic chats and notes (committable, no personal data)
// bun learner/corpus.ts --from-ns <namespace> [--out file]          a space's own documents (personal: goes to learner/private/)
//
// Synthetic corpus for the teacher (PLAN.v2 §6, step 1). Each made-up person gets a short history of dated chats and
// notes that mixes what the extractor finds hard (P1 baseline): assistant suggestions the user didn't accept, ones they
// did, hypotheticals, questions, small talk, relative dates, hearsay, and real changes over time (job, city, rent),
// so the relate step sees updates, duplicates and extensions too. Names and companies differ from eval/data on
// purpose; export.ts also drops anything that overlaps the eval sets.
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { rng } from "../eval/lib";

export type Doc = { id: string; person: string; date: string; content: string; kinds: string[] };

const NAMES = ["Ishaan", "Meera", "Tomas", "Ayesha", "Bruno", "Kavya", "Nadia", "Rafael", "Selin", "Dev", "Ama", "Lukas", "Priyanka", "Hugo",
  "Yara", "Kenta", "Zoya", "Mateo", "Ruth", "Arnav"];
const COMPANIES = ["Larkspur Health", "Quillon Systems", "Brightwater Logistics", "Tesselate", "Northcote Bank", "Kestrel Robotics",
  "Marigold Foods", "Pinecrest Media", "Orbitline", "Saffron Labs"];
const ROLES = ["backend engineer", "data analyst", "product designer", "ML engineer", "nurse", "teacher", "accountant", "site reliability engineer"];
const CITIES = ["Pune", "Kochi", "Indore", "Lisbon", "Austin", "Nairobi", "Leeds", "Osaka", "Porto", "Mysuru"];
const PETS = ["a beagle called Toffee", "two cats, Miso and Nori", "a parrot named Kiwi", "a rescue dog called Juno"];
const HOBBIES = ["bouldering", "baking sourdough", "playing the tabla", "trail running", "birdwatching", "chess", "pottery", "salsa dancing"];
const FOODS = ["spicy ramen", "masala dosa", "Ethiopian food", "anything with mushrooms", "Thai curries"];
const EDITORS = ["Neovim", "VS Code", "Helix", "Zed", "IntelliJ"];
const KIDS = ["Rhea", "Arjun", "Lila", "Omar", "Noor"];
const FRIENDS = ["Sam", "Farah", "Ravi", "Elena", "Jonah"];
const TOOLS = ["Postgres", "SQLite", "Redis", "DuckDB", "MongoDB"];

const DAY = 86_400_000;
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);

/** Every person's history, oldest document first. Deterministic for a given seed. */
export function synthetic(people = 60, seed = 20261130): Doc[] {
  const r = rng(seed);
  const pick = <T>(xs: T[]) => xs[Math.floor(r() * xs.length)];
  const other = <T>(xs: T[], not: T) => pick(xs.filter((x) => x !== not));
  const docs: Doc[] = [];
  for (let p = 0; p < people; p++) {
    const name = `${pick(NAMES)}-${p}`;
    const start = Date.UTC(2025, 0, 1) + Math.floor(r() * 300) * DAY;
    let t = start;
    const next = () => (t += (7 + Math.floor(r() * 60)) * DAY);
    const job = pick(COMPANIES), role = pick(ROLES), city = pick(CITIES), rent = 20 + Math.floor(r() * 40);
    const add = (kinds: string[], content: string) => docs.push({ id: `${name}-${docs.length}`, person: name, date: iso(t), content, kinds });

    // An introduction with stable facts and a preference, sometimes with an assistant suggestion left unanswered.
    const pet = pick(PETS), hobby = pick(HOBBIES);
    add(["facts", "preference", r() < 0.5 ? "suggestion-ignored" : "smalltalk"], [
      `User: Hi! Quick intro: I'm a ${role} at ${job}, living in ${city}. I have ${pet}.`,
      `Assistant: Nice to meet you! Anything I should keep in mind?`,
      `User: Keep answers short, and I'm really into ${hobby} at the moment.`,
      ...(r() < 0.5
        ? [`Assistant: You might enjoy joining a ${hobby} club in ${city}.`, `User: Hmm, maybe. Anyway, thanks!`]
        : [`Assistant: Got it, short answers it is.`, `User: Great, thanks.`]),
    ].join("\n\n"));

    next();
    // Relative dates the extractor must resolve, and a question that holds no fact.
    const kid = pick(KIDS);
    add(["relative-date", "question"], [
      `User: My daughter ${kid} has her school play next Friday, and I have a dentist appointment tomorrow.`,
      `Assistant: Busy week! Want a reminder for either?`,
      `User: No need. Do you think dentists open on Saturdays?`,
      `Assistant: Many do, but it varies by clinic.`,
    ].join("\n\n"));

    next();
    // A suggestion the user accepts (store the decision), and a hypothetical (store nothing).
    const tool = pick(TOOLS);
    add(["suggestion-accepted", "hypothetical"], [
      `User: I need a database for my side project, a small expense tracker.`,
      `Assistant: ${tool} would be a solid choice for that.`,
      `User: Sounds right, let's use ${tool} for it.`,
      `User: If I ever had more time I'd turn it into a proper app, but that's just a dream.`,
    ].join("\n\n"));

    next();
    // Hearsay: someone else's claim about the user, which must stay attributed.
    const friend = pick(FRIENDS), rumourCompany = other(COMPANIES, job);
    add(["hearsay"], [
      `User: Funny, ${friend} told me people think I'm moving to ${rumourCompany}. Not true at all.`,
      `Assistant: Rumours travel fast!`,
    ].join("\n\n"));

    next();
    // Real changes: a new job and a new rent. The relate step should see these as updates of earlier facts.
    const newJob = other(COMPANIES, job), newRent = rent + 2 + Math.floor(r() * 8);
    add(["update"], [
      `User: Big news, I just started as a ${role} at ${newJob}. Left ${job} last month.`,
      `Assistant: Congratulations!`,
      `User: Also my landlord raised the rent from ${rent},000 to ${newRent},000 rupees a month.`,
    ].join("\n\n"));

    // A plain note (not a chat), sometimes repeating an earlier fact (a duplicate) or adding detail (an extension).
    next();
    const editor = pick(EDITORS), food = pick(FOODS);
    add(["note", r() < 0.5 ? "duplicate" : "extension"], [
      `Notes to self:`,
      `- I code in ${editor}, with a dark theme.`,
      `- Favourite food: ${food}.`,
      r() < 0.5 ? `- I still have ${pet}.` : `- ${hobby[0].toUpperCase()}${hobby.slice(1)} twice a week, usually on weekends.`,
    ].join("\n"));

    // Sometimes a move to a new city, and some small talk that should yield nothing.
    if (r() < 0.6) {
      next();
      add(["update"], `User: We finally moved from ${city} to ${other(CITIES, city)} last week.\n\nAssistant: How are you settling in?`);
    }
    if (r() < 0.5) {
      next();
      add(["smalltalk"], `User: Morning! How's it going?\n\nAssistant: All good, how can I help?\n\nUser: Just saying hi.`);
    }
  }
  return docs;
}

/** A space's own documents (done, with text), oldest first. Personal data: keep it under learner/private/. */
export async function fromNamespace(ns: string): Promise<Doc[]> {
  const { sql } = await import("../server/src/db");
  const rows = await sql`select id, content, coalesce(doc_date, created_at) as date from documents
    where ns = ${ns} and status = 'done' and content is not null order by 3, pk`;
  return rows.map((d: any) => ({ id: d.id, person: ns, date: new Date(d.date).toISOString().slice(0, 10), content: d.content, kinds: ["own"] }));
}

if (import.meta.main) {
  const arg = (k: string) => (process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : undefined);
  const ns = arg("--from-ns");
  const docs = ns ? await fromNamespace(ns) : synthetic(Number(arg("--people") ?? 60), Number(arg("--seed") ?? 20261130));
  const out = arg("--out") ?? `${import.meta.dir}/${ns ? `private/corpus-${ns}` : "data/corpus"}.jsonl`;
  mkdirSync(dirname(out), { recursive: true });
  await Bun.write(out, docs.map((d) => JSON.stringify(d)).join("\n") + "\n");
  console.log(`wrote ${docs.length} documents to ${out}`);
  process.exit(0);
}
