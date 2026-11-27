# LinkBin file workflows

Task record at [.branch-records/1127-files-yaml/state.json](../../.branch-records/1127-files-yaml/state.json). The [approved scope](spec.md) covers collection, host cards, file ZIP downloads and selected YAML merging.

- Phase 5 implementation and offline validation, 2026-11-27. Worktree D:/proj/LinkBin-files-yaml-1127, branch 1127-files-yaml, recorded origin/main base 5f83d523e54a0ec70f8d268bcbd7275049b21fbf. The original worktree has four unpublished maintenance commits and a separate uncommitted registry edit.
- Checked eight Files downloads by SHA-256 against the live object index. Each has five proxy entries, three proxy groups and four routing rules. The settings and routing match, proxy names are distinct, and all eight files reuse the same three group names with different members. Credentials and source file data were kept out of the repository.
- Confirmed behavior uses the selected YAML version IDs and refuses all three group conflicts. The ZIP groups same-name files by source host.
- Review and verification complete at b47e875. 48 Worker suites, 763 tests; 25 UI tests passed. Both guards, Wrangler dry-run, browser layout at 1310, 800 and 390 pixels, and independent ZIP extraction passed.
- Next, publish the recorded commit using git push origin HEAD:refs/heads/main after confirming the remote base, then compare GitHub main to the new HEAD. Deployment is verified separately.
