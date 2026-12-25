-- 0010_hnsw_indexes.sql
-- Built now so the index is already there when a company grows; at this size
-- EXPLAIN shows the planner still reads the company's few passages exactly
-- (book lesson 19.13). vector_cosine_ops matches the <=> operator in the
-- search queries, so the planner can use it once the table is large enough.
create index if not exists policy_passages_embedding_hnsw
  on sales.policy_passages using hnsw (embedding vector_cosine_ops);

create index if not exists products_description_embedding_hnsw
  on sales.products using hnsw (description_embedding vector_cosine_ops);
