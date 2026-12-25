https://learn-mcp-step-08.liaqat-mcp.workers.dev/mcp

# Step 08 notes: Search by Meaning with pgvector

Defence video: to be added

## What I built

Copied step 07's multi-tenant sales server and added search by meaning inside the same Neon database: `policy_documents` and `policy_passages` (`embedding vector(1024)`), product description embeddings, `search_sales_policy`, `find_products` and admin-only `add_policy_document`, plus two companies' policies, `evals/retrieval.json`, CI retrieval eval and a deterministic test embedder.

Key choices:
- pgvector under the same forced row-level security as every business table, with `org_id` and the vector on the same row; all queries go through `forTenant`.
- One passage per numbered rule with its document and line, so every answer can cite its source.
- `bge-m3` on Workers AI (`AI` binding, 1,024 dimensions) embeds both passages and questions; a deterministic `test-lexicon-v1` embedder keeps CI offline.
- Measured abstain thresholds (0.60 real, 0.45 test) return no passages and tell the model to say the policies do not cover the question.
- No hybrid search: the words-search check showed no gain on the question set.

Run from `step-08-semantic-search-pgvector/`: `npm install`, `npm run typecheck`, `npm test`, `npm run embed`, `npm run eval:retrieval` (CI/test embedder), `npm run eval:retrieval -- --real`. Database changes go through `npm run db:migrate` and `npm run db:seed` against step 08's own Neon branches.

## Measured results

- `npm test`: 11 files, 63 tests passing.
- `evals/retrieval.json` (12 questions, 6 per company): bge-m3 at 0.60 — found in top three 10/10, correct abstentions 2/2 (answerable similarities 0.682–0.793); `test-lexicon-v1` at 0.45 — 10/10 and 2/2 (lowest answerable 0.471, highest off-topic 0.378).
- `EXPLAIN (ANALYZE, BUFFERS)` on 15 passages: before the HNSW index, bitmap heap scan via `policy_passages_pkey` plus top-N heapsort (8.6 ms cold); after `0010_hnsw_indexes.sql`, the planner still chose a sequential scan plus top-N heapsort (0.225 ms warm). The HNSW index starts to matter at thousands of passages per company.
- Storage and AI cost: 15 vectors = 60 kB against 1,269 bytes of passage text (~47×); ~4 KB per 1,024-dimension vector, so 1,000 passages ≈ 4.1 MB. At ~100 tokens per passage, bge-m3 ($0.012 per million input tokens, 1,075 Neurons per million) costs ≈ $0.0012 per 1,000 passages, inside the 10,000 Neurons/day free allowance.

## Testing

I tested in Claude and ChatGPT.

- Claude: [claude.png](claude.png), [claude-1.png](claude-1.png), [claude-2.png](claude-2.png), [claude-3.png](claude-3.png)
- ChatGPT: [chatgpt.png](chatgpt.png), [chatgpt-1.png](chatgpt-1.png), [chatgpt-2.png](chatgpt-2.png), [chatgpt-3.png](chatgpt-3.png)

## Reflection

- Learned: Search by meaning compares embeddings, and a similarity threshold lets the server cite a rule or abstain, while row-level security keeps each company's passages apart.
- Hard, and how I got past it: My test users weren't found when setting passwords, so I had OpenCode check the auth D1 and fix it before testing.
- Next, on my own: I'll add harder paraphrased and unanswerable questions, then check whether the 0.60 threshold still holds.
