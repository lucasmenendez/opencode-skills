# Resolving model roles in OpenCode v2

Configure ordered arrays of approved targets in the agentic-dev plugin options. Targets are provider/model[#variant]. The plugin checks availability and tool support, and rejects variants it cannot verify. No implicit paid-provider fallback is permitted.

Run agentic_model_inventory before work and record the actual selection. A nonempty agent list replaces its role list completely. With routing enabled, use agentic_model_resolve for each dispatch. Follow its chosen model and variant, including during recovery. Check agentic_provider_status for cooldowns and agentic_routing_status for decisions and pending work. Unknown quota gives no assurance of remaining credit.

With routing disabled, the registered agent uses the first available target at plugin setup. Inventory may change afterwards; if it differs, reload the plugin and verify the actual agent model before dispatch. An empty role is a blocker, not permission to use another model. The user can reorder approved targets and reload when a provider fails. Do not use an unavailable model.

Roles: auditor (independent deep reasoning), strong (architecture or critical fixes), standard (normal implementation and code mapping), fast (mechanical tasks). A model may serve multiple roles if explicitly approved; disclose when auditor independence is reduced.

Ledger example (illustrative, not valid model IDs):

    Models: auditor=provider/audit  strong=provider/strong  standard=provider/standard  fast=provider/fast
    Effort: auditor=high  strong=high  standard=inherit  fast=inherit

Effort records the selected variant or inherit; it does not override the provider's actual capabilities. Do not treat the original model catalog as an authorization list. Follow dispatch.md for recovery and routing changes.
