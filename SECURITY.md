# Security policy

## Reporting a vulnerability

Please report security problems privately, not in a public issue or pull request:

- Use GitHub's **Report a vulnerability** button on the [Security tab](https://github.com/Offprint-io/Offprint/security/advisories/new), or
- email **jon@jonrapp.dev**.

Include what you found, how to reproduce it, and what an attacker could do with it. You'll get a reply within a few working days. Please give us a reasonable time to fix the problem before you disclose it publicly. We'll credit you in the advisory if you'd like.

## Scope

In scope: this repository and the hosted service at offprint.io, including the MCP server (`/mcp`), the OAuth endpoints, the REST API (`/api/v1`), webhooks, and document access controls.

Out of scope: denial of service by volume, social engineering, reports from automated scanners without a demonstrated impact, and missing security headers that don't lead to an exploit.

## Supported versions

Fixes go to the `main` branch and to offprint.io. Self-hosted deployments should stay on a recent `main`.
