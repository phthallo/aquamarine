# Meaning trial

An experiment: does search by meaning find the right record more often than word search? Nothing here is part of Aquamarine, and nothing goes to main. The report is the message of the commit on `claude/meaning-trial-report`.

## The second run

Put the same two files as in the first run in `experiments/meaning-trial/model/`, under these names. Git ignores the folder: never commit them.

- `model.onnx`: the quantized ONNX file of `intfloat/multilingual-e5-small`, about 118 MB
- `tokenizer.json`: from the same place

Then, in `experiments/meaning-trial`:

```sh
cargo run --release --features model -- second
```

After building, it should take 7 to 8 minutes on the desktop of the first run, with one thread (worked out from its 460 s, not measured). It says how much is left. It writes `out/second.tsv`, with one line for each question, and `out/second.txt`, the report that it also prints. Send both back.

- `-- second --paragraphs` also makes the vectors by paragraph and fills those columns, which are "-" otherwise. About twice the time.
- `-- second --stand-in`, also without `--features model`, takes hashed words in place of the model. It tries everything else in 2 seconds and writes `out/stand-in.*`. Its numbers say nothing about meaning.
- `-- orders out/second.tsv` makes the orders and the cut-off again from the file, without the model.
- `-- memory` only measures memory: a process with the model and nothing else, as the plan's container would be. `second` starts it by itself. It needs Linux.

In the file, `part` is "choose" or "report" for every second of the first 156 questions, and "new" for the 30. Of the orders, the one with the most in the first 10 of "choose" is chosen, then in the first 5, then first. `words_score` is the share of the question's words that the record has, as word search doesn't give out its own score; the scores of meaning are closeness.

## What is here

- `data/`: invented records, 156 questions and the parts of the filler notes. `long-notes.txt` and `questions-2.txt` are the 15 long notes and 30 questions of the second run. All questions were written before any search was run on them. Don't change them.
- `src/second.rs`: the second run. `src/orders.rs`: its file, the orders and the cut-off. `src/exact.rs`: the rule for exact matches.
- `src/ways.rs`: word search as the server does it, passages, joining by rank (k = 60) and the simple rule that sorts the best 50 again.
- `src/storage.rs`: made-up vectors in an ordinary column against pgvector.
- `results/`: what the two commands printed.

## The first run

```sh
cargo test --release
cargo run --release -- search
export DATABASE_URL=postgres://…   # a throwaway database; the user must be allowed to add pgvector
cargo run --release -- storage fill 10000
cargo run --release -- storage bytes 10000   # or small, pgvector, hnsw
```

With the two files in `model/`:

```sh
cargo run --release --features model -- search
```

It prints the file's checksum, the time to load, embed and ask, the peak memory, and the same tables for meaning alone and for both, by paragraph and by section, each also sorted again.
