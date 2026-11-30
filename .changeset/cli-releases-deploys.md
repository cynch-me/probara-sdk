---
'@probara/cli': minor
---

`probara releases deploys <version> new -e <environment>` records a deploy of a release, which resolves the issues marked "Resolve on the next deploy" that were seen in that environment and logs them. `--name`, `--url`, `--started` and `--finished` (an ISO 8601 time with its offset, or unix seconds) describe the deploy; with `--dry-run`, `--json` and retries on 408, 429 and 5xx.
