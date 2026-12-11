# Research maintenance

## Decision and baseline

The research agent submits structured editorial data. Trusted default-branch code validates and applies it. GitHub Actions prepares a candidate with read-only repository permissions, then a separate write job verifies and opens a review PR. Existing Pages deployment publishes the reviewed result after merge to `main`.

Baseline `130cb8bc5282a89cbdc76614b957991e862933f5` has 93 topics, five facets, 30 milestones, five journeys and six frontiers at version 1.3.0. Regeneration was clean. Validation and 10 Python plus six Node tests passed. Nine existing readability advisories remain. Recorded HTTP observations included five reachable URLs and 152 unresolved network failures out of 157. A new direct cloud audit measured 157 network failures. The machine's scoped proxy can retrieve some official sources separately. The existing reader-comprehension review remains pending. The provider reported no open PRs at baseline inspection.

This design uses Git and PR history as operational state. The application stays a static, dependency-free site. AJV is a pinned development dependency. The accepted candidate stores provenance alongside the canonical JSON and generated outputs. Patches are limited to typed operations and safe prose. Topic, milestone, journey and bookmark IDs stay intact.

## Queue and publication

Submit through [the agent instructions](../research/AGENT-INSTRUCTIONS.md). Schedules run on Mondays and Thursdays in UTC. Delays are normal. Use **Actions → Research proposal queue → Run workflow** on `main` for an immediate run. If retrying a failed publication, start a fresh run so preparation and publication use the same attempt-scoped artifact. Leave queued work to process in coverage submission order by creation timestamp and then ID. One open automated editorial PR pauses the queue.

| State | Evidence |
| --- | --- |
| Submitted | Dedicated inbox branch exists |
| Validating | Current run discovers an exact SHA and inspects its tree and lineage |
| Rejected | Workflow log records a schema, lineage, conflict or no-op rejection |
| Accepted and applied | Candidate canonical changes and archived provenance exist in the isolated checkout |
| Quality checks or blocked | Build, audit, validation or test logs identify the phase and outcome |
| PR open | A matching editorial PR exists |
| Declined | Editorial PR closed without merge |
| Merged | Merge recorded in PR history and proposal archive on the default branch |

The read job retrieves a regular JSON blob by SHA and checks each commit against the declared base. It never checks out inbox code. The write job loads only the recorded audit and its manifest from the current run. It revalidates the inbox SHA, rebuilds and tests with trusted checkout code, and compares the entire tree. The editorial branch is created with an empty-ref lease. An existing branch is reused only if its parent and tree match exactly. Closed PRs stay closed. Neither job writes to the default branch.

If an interrupted push left a branch but no PR, dispatch again while the default base is unchanged. If the default branch moved or the editorial branch was modified, inspect both branch tips and the prior logs. Preserve any human changes, then retire the orphan branch with maintainer approval if recovery on the newer base is appropriate. Never force-update an active PR. A repeatedly blocked oldest submission requires a maintainer decision. Inspect its log, then preserve the SHA and retire its inbox branch before submitting a corrected proposal with a fresh ID. Keep rejected inbox refs or recorded SHAs as long as audit history is needed.

## GitHub prerequisites

GitHub-hosted Ubuntu supplies Python, curl and getent. The workflow installs development tooling with `npm ci --ignore-scripts`. Action references are full upstream commit IDs. Scheduled workflows require the file on the default branch. Keep human write permission scoped and protect the default branch and workflow changes. Only repository collaborators with appropriate trust should have workflow-editing and dispatch permissions.

The publish job requests `contents: write` and `pull-requests: write` for `GITHUB_TOKEN`. Check **Settings → Actions → General → Workflow permissions** for the repository's and organisation's policy on creating pull requests. Existing protections and reviewer requirements apply. A PR created by `GITHUB_TOKEN` can require a maintainer to approve its PR workflow before normal checks run. Check the PR's Actions and checks views. If normal PR CI requires a different trigger, have the owner evaluate a repository-scoped GitHub App with only contents and pull-request permissions. Do not substitute a broad personal token. GitHub event delivery and organisation policy must be confirmed on the actual editorial PR.

Check that the existing Pages workflow's deploy condition requires the default branch on every attempt. The queue has no Pages permission, does not merge, and creates only an editorial branch and PR. Approval is the publication boundary.

## Reference audit

Start a fresh network check with `npm run check:links` before rebuilding if an audit refresh is needed. The queue uses `--incremental`. It retains reachable and access-restricted observations up to 30 days, retaining their measured timestamps. It refreshes unresolved observations, new links and expired evidence. The monthly read-only audit uploads a full report for maintainer review. It does not change canonical audit data. Review any requests for updates separately. Audit v2 records the refreshed URL set and the full canonical fingerprint. The validator still accepts the untouched v1 baseline.

Auditing resolves and evaluates destination addresses, uses curl with a pinned address and ordinary hostname TLS verification, and checks each redirect itself. Its direct connection intentionally avoids ambient proxies and credentials. Time, redirect count and body reads are bounded. Cloud direct egress can fail even if its allowlisted proxy can read an official source. Hosted auditing happens in the read-only job. An affirmative missing response or rejected destination blocks the candidate. For new URLs, the queue also requires a reachable observation. Access restrictions, rate limits and timeouts remain unresolved. Each observation measures availability only. Scientific reviewers still verify the citation and its claim.

## Maintainer review and rollback

Confirm the source identity, review status and evidence locator. Read each claim against the primary source, including limitations. Inspect the archive and canonical diff. Check for drift in generated files, examine the actual reference observations, and confirm normal PR CI ran. Preview the affected guides and figures. Merge through the usual protected process if appropriate.

For a merged update that needs reversal, use a reviewed revert PR and regenerate dependent artifacts if later changes overlap. Recheck reference-set coverage and run validation and tests. If an editorial PR has not merged, closing it records the decision without changing site content.

Scoped updates leave the comprehensive snapshot date and application version unchanged. Proposals record their own search interval and their independently measured link checks. The About dialog shows recent targeted updates by coverage interval. A separately reviewed release can revise the application version and changelog together. Only a comprehensive editorial review should advance the overall snapshot.

### Inbox and publication

Never open or merge a PR from `research/inbox/*`. Those branches submit immutable data for the queue. Review and merge only the resulting `research/editorial/*` PR. Keep the normal build check required in branch protection so inbox changes cannot pass through a PR. CI also rejects added or modified inbox paths on default-branch pushes before Pages deployment. An older inbox file can be removed through a cleanup PR. Its history and accepted archive remain available.

Public freshness is derived from accepted `research/archive/` records in the published revision. The newest coverage-through date determines the month shown, with the full coverage interval available in About. This measures the scope of the targeted review. The comprehensive snapshot, software version and reference availability audit are displayed separately.
