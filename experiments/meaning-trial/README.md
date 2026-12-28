# Meaning trial

An experiment: does search by meaning find the right record more often than word search? Nothing here is part of Aquamarine, and nothing goes to main. The report is the message of the commit on `claude/meaning-trial-report`.

**The part with the model has never run.** The machine could not reach huggingface.co. `src/model.rs` compiles, and that is all that is known about it.

- `data/`: invented records, 156 questions and the parts of the filler notes. The questions were committed before the code. Don't change them.
- `src/ways.rs`: word search as the server does it, passages, joining by rank (k = 60) and the simple rule that sorts the best 50 again.
- `src/storage.rs`: made-up vectors in an ordinary column against pgvector.
- `results/`: what the two commands printed.

## Run

```sh
cargo test --release
cargo run --release -- search
export DATABASE_URL=postgres://…   # a throwaway database; the user must be allowed to add pgvector
cargo run --release -- storage fill 10000
cargo run --release -- storage bytes 10000   # or small, pgvector, hnsw
```

## With the model

On a machine that can reach huggingface.co, take the quantized ONNX file and `tokenizer.json` of `intfloat/multilingual-e5-small`, put them in `model/` as `model.onnx` and `tokenizer.json`, and note the revision and the licence. Then:

```sh
cargo run --release --features model -- search
```

It prints the file's checksum, the time to load, embed and ask, the peak memory, and the same tables for meaning alone and for both, by paragraph and by section, each also sorted again.
