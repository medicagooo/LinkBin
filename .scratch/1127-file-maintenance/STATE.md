# Files maintenance

Task record at [.branch-records/1127-file-maintenance/state.json](../../.branch-records/1127-file-maintenance/state.json). The [approved scope](spec.md) covers toolbar styling, aligned file rows, selected-file deletion and same-name YAML overwrite.

- Implementation worktree D:/proj/LinkBin-file-maintenance-1127, branch 1127-file-maintenance. The verified starting origin/main was 8f03f57553ed0337c316e7124f56b232a9ff3ed9. The original main worktree has four local maintenance commits and an uncommitted ledger edit.
- Implementation uses the existing file delete endpoint after calculating selected dependency order. The YAML preview identifies the active upload and writes through the existing version publisher when the exact target still matches.
- Next, run the regression tests and two review axes, repair findings, and commit a push declaration after verification.
