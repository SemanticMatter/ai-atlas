# Research proposal inbox

The inbox accepts one UTF-8 JSON file per branch. The [v1 schema](proposal.schema.json) describes required fields and allowed operation shapes. Read the [research policy](policy.json), [submission instructions](AGENT-INSTRUCTIONS.md) and [runbook](../docs/research-maintenance.md).

`base_commit` is the full default-branch commit from which the inbox branch is created. Dates use UTC ISO 8601. The coverage interval is inclusive and refers to the research search. Publication and revision dates describe sources. The audit measures HTTP availability independently. Omit optional bibliographic fields when they do not apply or cannot be verified.

Every operation carries a rationale and one or more claims with supporting source IDs and editorial assessments. Each source gives an evidence locator, relevance and limitations. A replacement supplies the exact previous string and the full proposed string. Supported topic fields are `context`, `plain`, `example` and `limitation`. Frontier replacements support `demonstrated`, `direction` and `caution`. Reference additions cite a source in the proposal. Related-topic additions are directed. Use stable IDs from the canonical records.

The proposal is capped at 64 KiB and permits up to 20 operations. Keep security-sensitive code, markup, shell expressions, arbitrary paths and patches out of the submission. Use the `excluded` field to explain promising candidates that need a separate editorial decision.

[Valid SLSA example](examples/example.json) and [invalid path example](examples/invalid.json) demonstrate parsing. Each uses the historical commit recorded in the example. To prepare a fresh submission, use a new ID, fetch the current default-branch commit, verify all assumptions against that commit, and update the proposal accordingly. The [archive](archive) carries accepted proposal inputs and applied operations in editorial PRs.
