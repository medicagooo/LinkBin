# Files maintenance

The user confirmed the plan on 2026-11-27 and explicitly approved overwriting a same-name uploaded file from the Merge YAML UI. The task includes implementation, review, repair, offline verification and a non-force push to GitHub main.

- Match the ZIP link's appearance to the adjacent toolbar buttons. Give each file row a dedicated source column with a shared position regardless of flags and timestamps. Keep rows readable on narrow screens.
- Add Delete selected to the Files toolbar. Ask before deleting, include the selected file count and explain the effect on download and share links. Only selected current version IDs may be deleted. If both an output and its source are selected, remove the result first. Preserve dependency checks and report each failed item. Keep retryable items selected.
- From Merge YAML, a same-name active upload is the overwrite target. Show its origin and exact path in preview and label the action Overwrite file. Generation rechecks the previewed version and holds the existing storage writer lease. It may use the version being replaced as an input. Preserve provenance, existing flags on replaced uploads and links that resolve to the latest version. Refuse a dependency loop. Keep files from other hosts separate.
- Without a matching upload, selected YAML uses the existing combined-file destination. Existing clients and saved-rule output continue to use their original namespace.
- Verify destructive behavior against simulated D1/R2. Production checks read the page and its layouts. Direct production deletion, overwrite and manual deployment are outside this task.
