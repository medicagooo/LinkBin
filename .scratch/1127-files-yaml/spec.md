# LinkBin file workflows

Approved on 2026-11-27. Implement, review, repair and push the verified work to origin/main.

- Collection shows one latest result per host, with time, outcome, counts and issue details. Successful manual collection immediately replaces that host's old result and clears its warning. Other overdue enabled hosts keep their own warnings. Existing receipts and the history API remain available.
- Hosts appear above source rules. Desktop shows four host cards per row and narrower views use two or one.
- Files show one row per stored file with source, path, size and stored time. Each live file offers download, direct link management, share and delete. The path-copy and importance buttons are removed. Existing object protection applies.
- Multi-select downloads one ZIP organized by host. Two hosts with the same filename both keep their file.
- Merge YAML accepts selected live YAML versions. The clmi.yaml template selects the files at /etc/s-box/clmi.yaml separately by host. Verify the eight live files before building the template. Remove the legacy mode, glob, preset and save-rule controls from the page. Existing legacy rules, results and API clients remain supported.
- Merge maps recursively, append unique sequence items in stable source order and preserve identical scalar values. Different scalar values, incompatible field types, different same-name sequence entries and invalid YAML are reported with field and source. Conflicts block output. Preview precedes explicit generation, which saves a downloadable file with source provenance.
- Use simulated D1/R2 and local browser fixtures for verification. Publication is a non-force push to origin/main. No production data changes or manual deployment are authorized.
