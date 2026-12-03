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
