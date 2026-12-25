# Multiprovider routing validation

Candidate `agentic-dev@0.1.0-alpha.1` on repository baseline `ba07421`.
OpenCode CLI and plugin SDK 2.6.7, Node.js 26.15.1, macOS.
The plugin remains private. The host tests used synthetic responses and disposable homes.

| Area | Evidence | Limits |
| --- | --- | --- |
| R00 | Inspected 2.4.4 and 2.6.7 contracts. The 2.6.7 host returned the session directly, supplied the default variant and reported a failed child after a synthetic quota error. | A driver initialization failure was observed before HTTP. No general terminal callback is assumed. |
| R01–R03 | Invalid-policy test failed before implementation. Parser, inventory, strict billing, health classification, elapsed cooldowns, stale observations, file corruption and two-process locking have regression tests. | Quota scopes rely on operator configuration. Coordination is local to one user and host. |
| R04–R05 | Tested cross-topic reservations, consumed intents, override rejection, changed destination and missing attachment. The packed plugin dispatched A then B in one native session. | The observed target is the OpenCode session selection. Downstream gateway routing remains opaque. |
| R06 | The native continuation kept one child ID and two model segments after a simulated failure. Unit tests reject active or uncorrelated children. | Git, background processes and compatibility of actual provider histories require manual review. Synthetic tests do not cover every crash point or disk exhaustion. |
| R07 | Checked the [Go](https://opencode.ai/docs/console/go/) and [Token Pass](https://vercel.com/docs/ai-gateway/token-pass) billing controls. Verified reactive handling of a synthetic provider.quota event. | No live credentials or subscription balances were used. No polling adapter was enabled. |
| R08 | Status tools report scoped health and recent decisions. Updated the skill, import transformations, provenance hashes and package manifest. | Raw responses, keys and prompts are excluded from router state. Keep user-supplied delivery evidence free of secrets. |
| R09 | Verified switchModel on an idle synthetic session. | Automatic controller failover remains disabled. No cross-provider production history was replayed. |
| R10 | Passed 48 Node tests, content and syntax checks, diff whitespace validation, npm pack dry run and local tarball installation. Both native scenarios passed against the installed package, including worker tool visibility and rereading the unchanged ledger after rollback. | No live paid smoke test, publication or production rollout. |

Independent review identified an unsafe substitute child ID, an outcome race and
potential interference with pre-existing agents. The router now requires native
correlation, writes outcomes under the router lock and checks ownership in dispatch
and health hooks. Uncertain work stays blocked until reconciled.

Reproduction and operator rollback steps are in the [plugin guide](../plugins/agentic-dev/README.md).
