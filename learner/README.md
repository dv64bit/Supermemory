# Learner-lite: our own small extraction model

PLAN.v2 §6. A small model is fine-tuned to do the engine's two hardest LLM jobs, `extract` and `relate`, by learning from a stronger
"teacher" model's answers. Only answers that pass our checks are kept. It runs faster and cheaper than the teacher, and it is used
only if it scores almost as well on the E2 test sets.

Nothing here uses paid APIs. The teacher is a local Ollama model. Training needs a GPU: a free Colab or Kaggle notebook is enough.

## Steps

Run these from the repo root. Steps 2, 3 and 6 need the teacher model in Ollama. Use the strongest model the machine runs well
(e.g. `qwen3:4b-instruct`, or bigger).

| # | Step | Command | Where |
|---|---|---|---|
| 1 | **Corpus**: synthetic chats and notes (60 people by default) | `bun learner/corpus.ts` | any machine |
| 2 | **Teacher pass**: dream the corpus through the real engine and record every extract/relate call | `cd server && LLM_MODEL=qwen3:4b-instruct bun ../learner/teach.ts` | a machine that runs the teacher well |
| 3 | **Filter**: keep only answers that pass grounding and come out the same twice | `cd server && LLM_MODEL=qwen3:4b-instruct bun ../learner/filter.ts` | same machine, same database |
| 4 | **Export**: `train.jsonl` / `val.jsonl`; anything overlapping the eval sets is dropped | `bun learner/export.ts` | any machine |
| 5 | **Train**: QLoRA, then GGUF Q4 | upload `learner/train.py` and `learner/data/dataset/*.jsonl` to a GPU notebook; `pip install unsloth`; `python train.py` | Colab / Kaggle (free GPU) |
| 6 | **Accept or reject**: E2 with the teacher, then with the student; compare | see below | machine with Ollama |

- **Time:** on a laptop CPU the teacher pass takes minutes per document (60 people is about 400 documents).
- **Smaller first run:** use `--people 10`, or `--limit N` on step 2.
- **Database:** step 2 creates the database `supermem_learner` fresh, so re-running it deletes the previous run's database (its memories and the cached teacher answers that step 3 reuses). Set `LEARNER_DB` to use another database name.
- **Files:** everything is written to `learner/data/` (git-ignored).

### Your own notes as training data (private)

```sh
cd server && bun ../learner/corpus.ts --from-ns personal          # -> learner/private/corpus-personal.jsonl
LLM_MODEL=qwen3:4b-instruct bun ../learner/teach.ts --corpus ../learner/private/corpus-personal.jsonl --trace ../learner/private/trace.jsonl
LLM_MODEL=qwen3:4b-instruct bun ../learner/filter.ts --trace ../learner/private/trace.jsonl
bun ../learner/export.ts --in ../learner/private/filtered.jsonl
```

`learner/private/` is git-ignored and must never be committed, because the repo is public. To train on both, concatenate the two
datasets' `train.jsonl` files.

## Use the student (step 6)

1. Turn the GGUF from the notebook into an Ollama model. Reuse the base model's chat template, so prompts are formatted exactly as in training:
   ```sh
   ollama pull qwen3:1.7b                      # the base the student was trained from
   ollama show qwen3:1.7b --modelfile | sed "s|^FROM .*|FROM ./student-Q4_K_M.gguf|" > Modelfile
   ollama create supermem-learner -f Modelfile
   ```
   The GGUF file name is whatever the notebook produced in `student/`; use it in the `FROM` line.
2. Measure the teacher and the student on the same E2 sets (they were kept out of training):
   ```sh
   cd server
   LLM_MODEL=qwen3:4b-instruct bun run eval:e2 --only relation          # teacher run
   LLM_MODEL=qwen3:4b-instruct LLM_MODEL_RELATE=supermem-learner bun run eval:e2 --only relation    # student run
   bun ../learner/accept.ts --teacher <teacher run id> --student <student run id>
   ```
   Run ids are the file names in `eval/runs/` without `.json`. To check extraction too, add `--only extraction` runs with
   `LLM_MODEL_EXTRACT=supermem-learner` and pass them as `--teacher-extraction` and `--student-extraction`.
3. **Thresholds:** the student is accepted only if it has relation accuracy ≥ 95% of the teacher's, a false-UPDATE rate no higher, a faster run, and (when given) extraction F1 ≥ 95% and a forbidden-fact rate no higher.
4. **If accepted:** put `LLM_MODEL_EXTRACT=supermem-learner` and `LLM_MODEL_RELATE=supermem-learner` in `server/.env`. The router sends just those two roles to the student; grounding, derive and chat stay on `LLM_MODEL`. This changes the pipeline version, so Settings → Re-dream can rebuild memories with the student, with a diff before anything changes.

## How the labels are checked (step 3)

- **Extract:** the teacher's candidates go through the engine's own grounding (D2):
  - the quote must be in the new text, and not only in the assistant's words;
  - relative dates are rewritten as real dates;
  - the LLM support check runs, answered from the teacher run's cache.

  Rejected candidates are removed from the target, so the student learns not to produce them.
- **Self-consistency:** each call is asked again at temperature 0.7. An example is kept only if every remaining fact (extract), or every op and target (relate), shows up in the second answer. An empty answer counts only if the second one is also empty.
- **Unit size:** one example is one engine call: a document's new text for extract, one batch of candidates and their neighbours for relate.

## Files

| File | Does |
|---|---|
| `corpus.ts` | synthetic corpus generator, or a space's own documents (`--from-ns`) |
| `teach.ts` | teacher pass through the real engine; records calls with `LLM_TRACE_FILE` (`server/src/llm.ts`) |
| `filter.ts` | grounding + self-consistency filter |
| `export.ts` | chat-format train/val split with the eval-overlap guard |
| `train.py` | QLoRA fine-tune (unsloth) and GGUF export, for a GPU notebook |
| `accept.ts` | teacher vs student E2 comparison against the plan's thresholds |

Tests: `server/test/learner.test.ts`. It uses the fake LLM as the teacher, covers every step except training, and runs the scripts end to end.
