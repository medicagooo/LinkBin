# LinkBin D1 usage repair

Task record: [state](../../.branch-records/1204-d1-usage-repair/state.json) and [events](../../.branch-records/1204-d1-usage-repair/events.jsonl).

## Scope and current phase

The user authorized review, repairs, local verification and a fast-forward push to `origin/main`. The immediate acceptance criterion is to remove the largest measured source of D1 reads while preserving rotation, resume, receipts, budget enforcement and recovery. The broader request also asks for half the production code and 100× end-to-end performance. Those goals remain open.

On 2026-12-04 the clean primary worktree at `D:/proj/LinkBin` matched GitHub `main` at `42c247a92ce6d127cbd45b1c85bbe9f558549d9e`. The changes are in `346c5ec` and `ca8ac37`. The implementation uses the existing Cloudflare schema.

Offline verification from `D:/proj/LinkBin` passed 775 Worker tests across 48 suites, 28 UI behavior tests, both guards and the Wrangler dry run. The two review passes found a pre-existing freshness error. The added regression failed before `ca8ac37` and passed after it.

## Evidence and next checks

Cloudflare D1 Query Insights for `linkbin-db`, queried on 2026-12-04 for the preceding 24 hours, reported 4,799,723 reads for the rotation query across 292 executions and 97,608 reads for the inventory query. The alert is account-wide. See [D1 metrics and analytics](https://developers.cloudflare.com/d1/observability/metrics-analytics/) and [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/), checked on 2026-12-04.

- `src/index.ts` selects one indexed latest attempt per enabled Host. On the 16,401-run Workers fixture, the old selection read 16,405 rows and the repaired selection stays below 20. In a local SQLite test with 50 warm-ups and 500 samples per query on the same-sized history, query P95 was 3.02 ms before and 0.015 ms after.
- `src/storage.ts` reads object metadata in ID pages, keeping the newest row per R2 key. The same map identifies orphan bytes. On the 601-row Workers fixture, inventory fell from 183,902 to 3,004 D1 reads. Multiple pages, legacy repeated keys, remaining retained bytes and orphan R2 bytes are covered.
- The freshness endpoint fetches the latest attempt using the same start-time and ID ordering as the run list. Both endpoints use the newest successful completion time. A failed attempt remains visible without marking a Host fresh. The response shape is unchanged.
- `src` is 12,786 lines, down from 12,824. D1 read reduction and local SQL P95 have been measured. Overall production latency and a full-day read total need live evidence.

Check the pushed commit's `Workers Builds: linkbin` check with `gh api repos/medicagooo/LinkBin/commits/<main-sha>/check-runs`. Verify the newest deployment for `linkbin` and use the normal Cron invocation as the first live sample. From `D:/proj/LinkBin`, run `node node_modules/wrangler/bin/wrangler.js d1 insights linkbin-db --time-period 24h --sort-by reads --limit 20 --json`. Match the new rotation query and verify its read count. Compare a full post-rollout UTC day with a comparable baseline before declaring the quota issue resolved at the account level.

## Remaining design work

Collection currently checks capacity before opening a remote stream and checks it again under the write lease. Both checks enumerate the D1/R2 inventory. Reducing this further needs a measured design for sharing an admission decision without losing serialization and recovery. Collection streams and hashes files before deciding content is unchanged, which detects edits that preserve timestamps and sizes. Any metadata shortcut must retain that property. Operator history still calculates exact completion dates from recorded runs. Inventory and history cost should be remeasured against larger real datasets after rollout.
