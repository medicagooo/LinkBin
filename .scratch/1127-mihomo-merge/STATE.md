# Mihomo merge compatibility

The [task record](../../.branch-records/1127-mihomo-merge/state.json) covers conditional local repairs after testing LinkBin output with an actual Mihomo core. Base origin/main was 04cbb0a12d82ff3261bb8f9a93902bfbcc6d77e0. Implementation is in D:/proj/LinkBin-mihomo-1127 on 1127-mihomo-merge.

The baseline refused the eight clmi.yaml files and emitted invalid YAML for a synthetic cross-kind name collision. Matching group options now permit member union in the selected Mihomo profile path. Other named conflicts still stop publication. The actual eight inputs produce 40 proxies, three groups and four rules. Mihomo v1.19.34 accepted the output with -t. Sources and reproduction are recorded in the [YAML research note](../../docs/research/2026-10-08-yaml-policy-references.md).

771 Worker tests across 48 suites passed. The UI tests, guards and offline build passed. The verified YAML is in the local Downloads folder. Verified local code is 674cf3ebb1563ef402a7f97377277058e0c5122e.

Publication is authorized. Check that origin/main still matches the recorded base, push the declaration commit to refs/heads/main, then verify GitHub and the Cloudflare build.
