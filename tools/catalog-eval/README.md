# Catalog vector pilot

This compares custom Mood page one with description search off and on, using 2,000 public titles and 60 prompts. There are 40 development prompts and 20 held out. Nineteen held-out prompts have one or more target titles. Translations share a split and count as one idea for the grouped bootstrap.

## What changed on page one

| Held-out recall@10 | Off | On |
| --- | ---: | ---: |
| English (6 prompts) | 26.7% | 45.3% |
| Spanish (6 prompts) | 27.8% | 65.3% |
| French (7 prompts) | 14.3% | 60.7% |
| Overall | 22.5% | 57.3% |

Recall counts how many expected titles made the top ten on each prompt, then averages over prompts. The gain was 34.8 percentage points. With just 11 distinct held-out ideas the 95% grouped bootstrap interval runs from −5.2 to +68.4 points. Treat this as pilot evidence. One combined vector plus keyword retrieval beat the separate story and feel lists at the top ten in this sample. Check again on a larger set before committing to a model.

The Worker and app serve different lists. Worker retrieval found 47.5% of expected titles at ten, against 24.2% for the catalog query. The app adds other sources and ranks the pool again. Its “short” control means up to 89 minutes. The Worker-only trials also exercise exact 75 and 90 minute limits. There were no duplicate IDs on a page or violations of the selected controls. Descriptive constraints can still fail. The new system offered *Saw* for a funny zombie film and *The Sound of Music* for a cowboy musical set on a submarine.

## Repeat the local run

Use Node 22 or later with SQLite support, an isolated Python environment with PyTorch and `sentence-transformers`, and a local copy of the current 768-dim model (`@cf/google/embeddinggemma-2`, matching `EMBED_DIMS` in `tools/catalog-shared/vector.mjs`). The saved historical baseline in `results/summary.json` was generated with `BAAI/bge-m3` revision `5617a9f61b028005a4858fdac845db406aefb181` (1,024 dims, `NEIGHBOUR_FLOOR = 650`). Use a dedicated scratch directory per model. The runner recreates its `catalog.sqlite` and keeps `vectors.sqlite`.

```sh
node tools/catalog-eval/run.mjs --python <venv-python> --model <embedding-model-folder> --work <scratch-directory>
node --test "tools/catalog-eval/test/*.test.mjs"
```

The runner uses the real index job, Worker and app ranking code. It simulates D1, R2, Vectorize and TMDB discovery on the sample. It searches vectors exactly. The hosted index uses approximate search. OpenRouter stays off. Local timings exclude device rendering and network latency. Neither production performance nor AI-enabled ranking can be inferred from these results.

## Blind grading

On the 2,000-title pilot, a model graded shuffled results for 20 held-out prompts. Mean
nDCG@10 went from 0.199 to 0.735. English went from 0.279 to 0.740, Spanish from 0.166 to
0.703 and French from 0.148 to 0.757. The More Like This model review preferred the added
story matches 15 times, preferred the original list 5 times and tied 4 times. Neither exercise
measures real viewer preference. The initial BGE-M3 per-seed For You pilot found the same number of
held-out favorites in both modes, 11 of 24 for sparse histories and 10 of 24 with one dominant
series; REV 183 replaced that design with opt-in beta Tower D (`POST /v1/for-you/search`,
multi-cluster taste centroids + Rocchio negative repulsion, off by default).

For a metered replay against the hosted beta, run
`node tools/catalog-eval/beta.mjs <path-to-matching-catalog.sqlite>`. This sends the 20 fixed
held-out prompts, checks hard filters and duplicates and scores recall on the app’s first page.
It uses the full snapshot to simulate TMDB, warms the catalog answers and keeps OpenRouter off.
The printed request times exclude device rendering.

On the 53,901-title snapshot `full-2026-12-12T10-46-21-030Z`, all 20 beta responses were
hybrid and both sets of pages passed the filter and duplicate checks. Mean recall@10 on the
19 prompts with expected titles rose from 2.1% to 18.2% (English 6.7% to 8.9%, Spanish 0% to
26.4%, French 0% to 19.0%). The much larger pool makes finding the named examples harder.
The hosted requests took 351–508 ms. These warmed replays do not establish the time to the
first row on a device or how often a cold response misses the app deadline.

In a separate cold replay of the first nine held-out prompts with simulated TMDB and live
catalog requests, none of the nine description responses arrived within 200 ms of the other
sources finishing. With a 400 ms grace period, seven BGE-M3 responses arrived in time (4 of 9 on
EmbeddingGemma 2); REV 183 raised the opt-in Browse grace period to 900 ms (8 of 9 cold EmbeddingGemma 2
openings landed in time). Measure first-row latency against the 200 ms p95
target on a signed-in device before considering a wider rollout. All 24 More Like This seeds
returned 18 same-media story matches apiece, with the original neighbor lists unchanged.

## Model upgrade: `@cf/google/embeddinggemma-2`

Local BF16 benchmarking on the same 2,000-title sample (768 dims, `DOCUMENT_PREFIX` / `QUERY_PREFIX`)
measured a 95th-percentile random-pair cosine of `0.759`, setting `NEIGHBOUR_FLOOR = 760` in
`vera/proofs/CatalogVectorSpec.lean` and `tools/catalog-shared/vector.mjs`. Held-out Moods
recall@10 rose from `52.0%` (BGE-M3) to `67.4%` (+15.4 pts, 95% grouped bootstrap `[-4.0, +36.7]`),
with 181/183 franchise collection hits and 41.0% reranked More Like This recall@9 (14/24 seeds).

On the live 53,901-title snapshot `full-2026-12-12T10-46-21-030Z` (`vera-titles-g2-b`, 53,881
vectors, 53,303 titles with semantic neighbors), `beta.mjs` returned 20/20 hybrid responses with
zero duplicates or filter leaks. Held-out recall@10 rose from `2.1%` (off) and `18.2%` (BGE-M3)
to `30.4%` (English `24.2%`, Spanish `31.9%`, French `34.5%`). Hosted `/v1/moods/search` latency
was `328–1603 ms` (median `658 ms`), and `4` of `9` cold openings arrived within the earlier 400 ms grace
period (raised to 900 ms in REV 183, landing `8` of `9` cold openings in live verification).
On the signed beta bundles, More Like This changed `21` of `24` lists with `30` added
story matches on both phone and TV. For You multi-cluster taste centroids (`POST /v1/for-you/search`)
on the 53,881 real EmbeddingGemma 2 vectors lifted 24-case holdout Recall@20 from `11/24 (45.8%)`
to `14/24 (58.3%)` sparse (MRR `0.182 → 0.255`) and `10/24 (41.7%)` to `13/24 (54.2%)` under
heavy-viewing stress (MRR `0.158 → 0.208`), with `0` negative leaks and `$0` Workers AI cost.

Give a reviewer only the matching `results/*.jsonl` packet and a copy of the blank `*.answers.json` form. Keep the results, model answers and code out of view. Use the same order shown. Each Mood question pools the two top-ten lists, hides rank, removes duplicates and shuffles the titles. Each More Like This question preserves list order and randomizes the sides. Descriptions are truncated to 240 characters.

Fill the copy and set `reviewer` to `human` or `model`. To score the copy or generate a fresh pair of files after a rerun, run the corresponding commands from the repo root.

```sh
node tools/catalog-eval/blind.mjs score <filled-moods.json>
node tools/catalog-eval/blind.mjs score <filled-neighbors.json> vera/tools/vector-more-like.json
node tools/catalog-eval/blind.mjs prepare <new-moods-prefix>
node tools/catalog-eval/blind.mjs prepare <new-neighbors-prefix> vera/tools/vector-more-like.json
```

All grades are required. A prompt with no positive grade is counted separately and omitted from mean nDCG. The scorer rejects answers for different packets. The included model forms are exploratory judgments by models involved in this project. They do not establish how independent human reviewers would score the pages or which lists viewers prefer.
