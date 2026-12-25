# agentic-dev

OpenCode v2 server plugin for the `subagent-driven-development` skill.

Add the local package directory to `plugins` in `opencode.json(c)`:

```jsonc
{
  "plugins": [
    {
      "package": "/absolute/path/opencode-skills/plugins/agentic-dev",
      "options": {
        "models": {
          "auditor": ["provider/model#high"],
          "strong": ["provider/model"],
          "standard": ["provider/model"],
          "fast": ["provider/model"]
        }
      }
    }
  ]
}
```

Replace every example target with an approved model available to OpenCode. Roles
without an available target are not registered. This is an alpha source package;
it is not published to npm. The plugin's visible-tool filtering is not a security
boundary; use OpenCode's native agent permissions for security-sensitive work.

## Routing across subscriptions

Use OpenCode and `@opencode/plugin` 2.6.7. Without `routing.enabled` the
plugin keeps setup-time selection and the original delivery operations.
Enabling routing authorizes the plugin to supply a native model override
from the configured list for each managed subagent. Controller switching requires separate opt-in. Other tools and providers remain subject to OpenCode permissions.

Example plugin **options** with illustrative IDs and conservative defaults.

```json
{
  "models": {
    "fast": ["opencode-go/<model-id>", "gateway/<vendor>/<model-id>"],
    "agentic-mapper": ["gateway/<vendor>/<model-id>#high"]
  },
  "routing": {
    "enabled": true,
    "strategy": "priority",
    "failover": true,
    "maxFailovers": 2,
    "cooldownSeconds": 300,
    "allowOverage": false,
    "providers": {
      "opencode-go": { "quotaScope": "go-team", "billingVerified": false },
      "gateway": { "quotaScope": "token-pass-team", "billingVerified": false }
    }
  }
}
```

1. Connect the providers through OpenCode. Replace all placeholder IDs,
   including `gateway`, with entries from `opencode models`. Confirm tool
   support and variants with `agentic_model_inventory`. A nonempty agent
   list fully replaces its role list. Agents need a usable model at setup.
2. Disable **Use balance** in [OpenCode Go](https://opencode.ai/docs/console/go/).
   For [Vercel Token Pass](https://vercel.com/docs/ai-gateway/token-pass),
   create a key with **Restrict to Token Pass only**. A standard key may
   fall back to billed Gateway credits. Verify the account, model coverage,
   limits and credential actually used. Never paste secrets into options or prompts.
3. Set `billingVerified: true` only for routes where you verified external
   enforcement. The example blocks both routes until then. This flag records
   operator confirmation. It cannot change billing. Setting `allowOverage:
   true` permits routes without confirmation and can incur charges.
4. Use the same nonsecret quotaScope for accounts sharing a subscription
   across projects and provider aliases. Keep distinct accounts separate.
   Model lists give no remaining balance. No verified live allowance adapter
   ships with this version. Check provider dashboards. Unknown health permits
   a request only under the configured billing policy.

### Dispatch and recovery

Create `.delivery/<topic>/progress.md` before initialization. From the parent
session, use the following sequence.

1. Call `agentic_delivery_state` with operation `init` and the topic.
2. Call `agentic_model_resolve` with topic, taskID and agent. An optional
   model must exactly match an authorized reference. A blocked decision has
   no usable reservation. Check `agentic_routing_status` for recent decisions and
   `agentic_provider_status` for current health.
3. Within 120 seconds call `agentic_delivery_state` with operation `intent`,
   topic, taskID and decisionID. Dispatch native `subagent` with agent,
   description and prompt. The before hook checks inventory, policy and the
   single pending reservation. A changed route requires a fresh decision.
   The after hook records the native child ID and session model. This
   verifies OpenCode selection only. An opaque gateway can route internally.
4. Record `outcome` with taskID, attempt and concise evidence after the child
   stops. Review changes before marking completed. For a failed or uncertain
   dispatch, inspect Git, worktrees, jobs and reports. Call `reconcile` with
   topic, taskID, attempt, reviewed=true and evidence. A missing native child
   ID after dispatch or conflicting model requires operator investigation.
   Never substitute an unrelated child ID or automatically replay a prompt.
5. For a compatible, terminal child in returned state, pass its sessionID,
   reviewed=true and evidence to resolve. Repeat intent and pass the same
   sessionID to subagent with only the remaining work. For a replacement,
   omit sessionID after closing the previous attempt. Verify edits and
   external processes manually. Terminal session state cannot prove that
   external processes stopped. Do not recover a cancellation automatically.

One pending dispatch is allowed per parent across topics. Active children
can run concurrently. The ledger keeps schema 1 with additive segments.
The target-change budget (0–10, default 2) applies across a task's attempts
and continuations. A new task starts with priority order. The controller
can be switched manually through OpenCode when idle. Check history and
tool compatibility first. For automatic controller switching, merge these
fields into the routing policy and approve billing separately for each provider.

```json
{
  "failover": true,
  "maxFailovers": 2,
  "controller": {
    "enabled": true,
    "models": [
      "opencode-go/deepseek-v4.1-flash",
      "commandcode/deepseek/deepseek-v4.1-flash",
      "vercel/deepseek/deepseek-v4.1-flash"
    ]
  }
}
```

Use at least two distinct providers in priority order. The controller only
moves forward. Set maxFailovers to the number of providers minus one to
allow every step. The current position counts against that budget. Unavailable
or unverified candidates are skipped. The plugin correlates a provider.quota
retry with the terminal failure event, verifies the root session is idle and
still uses the failed model, then selects the next eligible model for the next
message. It never prompts, repeats tools or changes back automatically.
If the event is missing or no target is eligible, switch manually.
Review interrupted children before continuing.

Connect Command Code with `opencode auth login commandcode`. Check the exact
case of each model ID with `opencode models`. The [GOAT plan](https://commandcode.ai/docs/plans/goat)
can use extra credits after the allowance runs out. Verify the billing limits
before setting billingVerified. Give the subscription a distinct quotaScope.

### Operations and rollback

Local health and pending reservations live in
`$XDG_STATE_HOME/agentic-dev/routing.json` (default
`~/.local/state/agentic-dev/routing.json`). Use a private local directory
on one host. A 429 cools down the model, while SDK `provider.quota`
blocks its quota scope. A 401 disables that provider. An expired cooldown
allows a single probe under a 60-second lease. Cooldown base is 1–86400
seconds. Unknown resets stay blocked until verified by an operator.

Stop dispatches and reconcile active work before maintenance. Back up
routing.json and delivery ledgers. With all writers stopped, clear only
the affected health entry after verifying a reset or renewed credential.
Preserve pending reservations. Investigate stale locks and corrupt files
before restoring a known good backup. Never discard an unresolved intent.
To roll back, set `routing.enabled` to false and reload the plugin.
Keep ledgers and routing state for review. Do not downgrade during a dispatch.

### Verification

Run `npm test`, `npm run check` and `npm run check:syntax` from the repository
root. For the optional native test, install the matching SDK outside the
repository and provide its node_modules directory.

```sh
sandbox=$(mktemp -d)
npm install --prefix "$sandbox" --ignore-scripts @opencode/plugin@2.6.7
npm run test:routing-host -- "$sandbox/node_modules"
(cd plugins/agentic-dev && npm pack --dry-run)
```

The test uses disposable homes, three fake chat providers, a synthetic 429
and local HTTP responses. It checks a new child, same-child continuation
and two controller switches in the same session without replay. Live smoke testing requires explicit approval,
a nonproduction project and a spending cap. Never exhaust a paid plan
to test recovery.
