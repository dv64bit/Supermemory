# Student training (PLAN.v2 §6, steps 3-4): QLoRA fine-tune of a small instruct model on the exported dataset, then a
# GGUF Q4 export for Ollama. Runs on a free GPU notebook (Google Colab T4, or Kaggle P100/T4); a CPU-only machine
# can't train it. Not run in CI and not tested here (no GPU on the dev machine): read it before running.
#
# In a Colab/Kaggle notebook (GPU runtime):
#   1. Upload learner/data/dataset/train.jsonl and val.jsonl (from `bun learner/export.ts`) next to this file.
#   2. !pip install unsloth
#   3. !python train.py                      # or: !python train.py --base unsloth/Qwen3-4B --epochs 2
#   4. Download student/*.gguf (the Q4_K_M file) and follow "Use the student" in learner/README.md.
#
# Base model: Qwen3 (Apache-2.0), the same family as the teacher, so the chat template and JSON habits carry over.
# 1.7B fits a free T4 comfortably; 4B fits with batch size 1. Training uses the non-thinking chat template, which is
# how the engine calls the model (reasoning_effort: "none").
import argparse
import json

from unsloth import FastLanguageModel
from unsloth.chat_templates import train_on_responses_only
from datasets import load_dataset
from trl import SFTConfig, SFTTrainer

p = argparse.ArgumentParser()
p.add_argument("--base", default="unsloth/Qwen3-1.7B")
p.add_argument("--train", default="train.jsonl")
p.add_argument("--val", default="val.jsonl")
p.add_argument("--epochs", type=float, default=2)
p.add_argument("--max-len", type=int, default=4096)  # extract inputs are a document unit; 4k tokens covers them
p.add_argument("--out", default="student")
args = p.parse_args()

model, tokenizer = FastLanguageModel.from_pretrained(args.base, max_seq_length=args.max_len, load_in_4bit=True)
model = FastLanguageModel.get_peft_model(
    model,
    r=16,
    lora_alpha=16,
    lora_dropout=0,
    target_modules=["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"],
    use_gradient_checkpointing="unsloth",
    random_state=3407,
)

data = load_dataset("json", data_files={"train": args.train, "validation": args.val})


def render(example):
    # The exact system prompt + JSON input the engine sends, and the teacher's filtered JSON answer.
    return {"text": tokenizer.apply_chat_template(example["messages"], tokenize=False, enable_thinking=False)}


data = data.map(render, remove_columns=data["train"].column_names)
trainer = SFTTrainer(
    model=model,
    tokenizer=tokenizer,
    train_dataset=data["train"],
    eval_dataset=data["validation"],
    args=SFTConfig(
        dataset_text_field="text",
        max_seq_length=args.max_len,
        per_device_train_batch_size=1 if "4B" in args.base else 2,
        gradient_accumulation_steps=8,
        num_train_epochs=args.epochs,
        learning_rate=2e-4,
        warmup_ratio=0.03,
        lr_scheduler_type="cosine",
        logging_steps=10,
        eval_strategy="epoch",
        output_dir=f"{args.out}-checkpoints",
        report_to="none",
        seed=3407,
    ),
)
# Learn only the answers: the loss ignores the system prompt and the input JSON.
trainer = train_on_responses_only(trainer, instruction_part="<|im_start|>user\n", response_part="<|im_start|>assistant\n")
stats = trainer.train()
metrics = trainer.evaluate()
print(json.dumps({"train": stats.metrics, "val": metrics}, indent=2))

# GGUF Q4_K_M for Ollama / llama.cpp, plus the LoRA adapter for later experiments.
model.save_pretrained(f"{args.out}-lora")
tokenizer.save_pretrained(f"{args.out}-lora")
model.save_pretrained_gguf(args.out, tokenizer, quantization_method="q4_k_m")
print(f"done: {args.out}/ holds the GGUF; see learner/README.md, 'Use the student'")
