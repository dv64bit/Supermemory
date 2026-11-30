# Deferred items

Things we have decided to skip for now and must come back to. Each entry says why it was deferred and when to pick it up. When an item is done, move it to the "Done" section with the date and a link to the commit or report.

## Open

### 1. Benchmark against Supermemory local (the "oracle")

- **Added:** 2026-10-22
- **What:** Run Supermemory's free, closed-source engine ("Supermemory local", via `npx supermemory local` or its Docker image) next to our server. Feed both the same MemoryBench conversations and questions (LongMemEval-S, LoCoMo, ConvoMem), with both pointed at the same local Ollama model, and compare accuracy per category, latency and tokens. This is how "match or beat Supermemory" becomes a number (PRD.v2 metrics table, PLAN.v2 §5 E3).
- **Why deferred:** The owner chose to do it once building is done.
- **Until then:** E3 compares our engine only against a plain chunk-RAG baseline and against our own earlier runs.
- **Before running it, check:**
  - whether it works with an Ollama endpoint;
  - whether it needs an account or contacts Supermemory's servers;
  - its licence terms.
- **Rules:** Use it only as a black box through its public API, never decompile or copy it. Run it on a different port from ours (both default to 6767).
- **When:** After the v2 engine and retrieval are built (after P6 at the earliest).

### 2. E3 end-to-end benchmark (MemoryBench: LongMemEval-S, LoCoMo, ConvoMem)

- **Added:** 2026-10-22 (P1-D)
- **What:** Ingest each benchmark's conversations into our server, answer its questions from retrieved memory, and judge the answers. Report accuracy per category (knowledge update, temporal reasoning, multi-session, abstention), latency and tokens. Do the same for a plain-RAG baseline. PLAN.v2 §5 E3; it is also the harness the oracle comparison (#1) needs.
- **Why deferred:** The owner's call. As published, MemoryBench (`github.com/supermemoryai/memorybench`, MIT, checked 2026-10-22) cannot run without paid APIs, which this project doesn't use:
  - Its answering and judge models are hard-wired to OpenAI, Anthropic or Google, with fixed model IDs (`src/utils/models.ts`, `src/orchestrator/phases/answer.ts`, `src/judges/*`).
  - Its `rag` baseline uses OpenAI embeddings.
  - Its `supermemory` provider already speaks the v5 API and honours `SUPERMEMORY_BASE_URL`, so it can target our server without changes.
  - Datasets download at run time (LongMemEval-S from Hugging Face `xiaowu0162/longmemeval-cleaned`).
- **Options found** (pick one when this is picked up):
  - **a.** A small runner of our own in `eval/e3/`. It would use the same datasets and ingest sessions the way MemoryBench's supermemory provider does. Answering and judging run on Ollama through our LLM router, reusing MemoryBench's answer and judge prompts with their MIT notice. The plain-RAG baseline is our server in chunks-only mode.
  - **b.** Fork MemoryBench's `src/` (MIT notice kept) and patch it for an OpenAI-compatible endpoint. This stays closest to upstream, but brings ~70 files and new dependencies.
- **Until then:** quality is measured by E2 (extraction, relation, grounding, retrieval) only. There is no end-to-end QA accuracy number, and no "≥ Supermemory" claim can be made.
- **When:** Once local Ollama is running and E2 has a real-model baseline; at the latest before the oracle benchmark (#1).

### 3. D9: incremental LLM profile

- **Added:** 2026-10-24 (P3)
- **What:** PLAN.v2 §3 D9: after each dream, update only the affected profile sections with an LLM (`profile` role).
- **Why deferred:** The profile is still built from live memories on every read, with no LLM, and that already reflects every change Dreamer v2 makes. An LLM rollup adds a call per dream on a CPU-only model. It belongs with `x/context` (token-budgeted context assembly) in P4, where we can measure whether a summary beats the raw list.
- **When:** P4.
- **P4 decision (2026-11-25):** keep the LLM-free profile. `x/context` packs the ranked lists within its budget, and at 100k memories profile p95 is 34 ms. An LLM summary per dream would cost seconds of CPU per document, and there is no eval yet that shows a summary helps. Revisit when E3 (#2) can measure answer quality.

### 4. Conversation debounce (idle 120 s / end marker)

- **Added:** 2026-10-24 (P3)
- **What:** PLAN.v2 §3: wait until a conversation has been idle for 120 s (or an end marker arrives) before dreaming it.
- **Why deferred:** The problem it solved, re-extracting a whole chat on every turn, is fixed differently. An append-only re-ingest now dreams only the new text, with the last already-dreamed turn as context (`dream.ts` `unitOf`). Debounce would add latency to every chat-derived memory for no measured gain.
- **When:** Revisit if E2/E3 show facts split across turns being lost (e.g. a confirmation two turns after the suggestion).

### 5. Entity resolution: LLM tie-break

- **Added:** 2026-10-24 (P3)
- **What:** PLAN.v2 §3 D3: for ambiguous entity names, ask the LLM which existing entity is meant.
- **Why deferred:** D3 does exact/alias match, then embedding match (≥ 0.9, same type). There is no labelled entity set to show where that fails, and every LLM call costs seconds on the CPU model.
- **When:** When an entity eval set exists (P4, alongside the entity retrieval channel).

### 6. Cross-encoder rerank and LLM query rewrite (`rerank`, `rewriteQuery`)

- **Added:** 2026-11-25 (P4)
- **What:** PLAN.v2 §4.4: a cross-encoder (bge-reranker-base) over the top 50; v5 `rerank` and `rewriteQuery` turn them on. Today both are accepted and ignored.
- **Why deferred:**
  - P4 met its recall and latency goals without them (recall@10 0.955).
  - A CPU cross-encoder over 50 pairs costs on the order of a second, so it would stay off the default path anyway.
  - An LLM rewrite costs seconds on the local model.
- **When:** if E2/E3 show ranking errors that rules can't fix; measure rerank latency first.

### 7. Entity retrieval eval set

- **Added:** 2026-11-25 (P4)
- **What:** a retrieval set whose memories come through dreaming (with entities and aliases), so the entity channel ("my daughter" = Anika) is measured. 4 of the 5 misses left in `retrieval.v1` need it.
- **Why deferred:** dreaming needs the LLM, which this machine can't run at a usable speed. Alternatively, a `retrieval.v2` could load entity links directly.
- **When:** with the next real-model eval run (or as `retrieval.v2` with hand-written entity links).

### 8. pgvector ≥ 0.8 (iterative index scans)

- **Added:** 2026-11-25 (P4)
- **What:** this machine has pgvector 0.6, whose HNSW scan filters after the index. `retrieve.ts` `nearest` works around it with an exact rescan when the index comes back short. 0.8's `hnsw.iterative_scan` would make that fallback rare.
- **Why deferred:** it is a system package upgrade, the owner's call.
- **When:** before a deployment with several large namespaces.

### 9. Bun SQL: rows stored with another statement's parameters

- **Added:** 2026-11-25 (P4)
- **What:** after the migrations ran on the shared client, about 1 load in 6 stored rows with an earlier statement's parameters. Moving migrations to their own client stopped it in 12 of 12 loads, but the root cause isn't confirmed (DEVLOG 2026-11-25).
- **Next steps:**
  - make a minimal repro without our code;
  - check a newer Bun;
  - report it upstream.
  - Until then, the retrieval eval verifies its load.
- **When:** soon. If the cause is broader than the migrations, real memories could be stored wrong.

### 10. Learner-lite: the real teacher run, training and acceptance

- **Added:** 2026-11-30 (P9)
- **What:** run `learner/` for real:
  - the teacher pass and filter with a strong local model;
  - QLoRA training on a free GPU notebook;
  - the E2 teacher-vs-student acceptance (`learner/README.md`).
- **Why deferred:** this machine (WSL, 4.9 GB RAM, no GPU) can't run the 4b teacher at a usable speed or train at all. The pipeline is built and tested with the fake LLM; a 2-document smoke run used the real `qwen3:1.7b` (DEVLOG 2026-11-30).
- **When:** on a machine that runs the 4b model well (the collaborator's Mac), with a Colab/Kaggle GPU for step 5.

### 11. Learner-lite: public dialogue datasets

- **Added:** 2026-11-30 (P9)
- **What:** PLAN.v2 §6 also lists public dialogue datasets as teacher input. Today's corpus is the synthetic generator plus the owner's own documents.
- **Why deferred:** each dataset's licence must allow training a model that may be shared, and none has been checked yet.
- **When:** if the synthetic corpus proves too narrow (the student does well on it but poorly on E2).

## Done

(none yet)
