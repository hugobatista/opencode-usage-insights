# Security Policy

## Supported versions

The latest published release of `opencode-usage-insights` receives security
fixes. Older releases are not supported. The plugin targets OpenCode `>=2.6.3`;
OpenCode Desktop 2.6.3+ is required for the Psychoscript GUI part.

## Reporting a vulnerability

Please do not open a public issue for a security vulnerability. Use GitHub's
private vulnerability reporting:

https://github.com/hugobatista/opencode-usage-insights/security/advisories/new

Include the affected plugin version, the OpenCode version and platform, a
description of the issue, and reproduction steps. I will acknowledge the report,
coordinate a fix, and credit you in the advisory unless you prefer otherwise.

## Scope

The plugin runs locally inside OpenCode. The usage RPC (`server/rpc.ts`) and
the Desktop GUI manifest folder (`gui/`) are the main security boundaries. See
[docs/privacy.md](docs/privacy.md) for what is stored and which RPC methods
exist.
