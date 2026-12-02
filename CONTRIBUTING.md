# Contributing to Offprint

Thanks for helping. Bug reports, fixes, docs and features are all welcome.

## Before you start

- For anything larger than a small fix, open an issue first so we can agree on
  the approach before you spend time on it.
- Security problems: report them privately as described in
  [SECURITY.md](SECURITY.md), not in a public issue.
- Please follow the [code of conduct](CODE_OF_CONDUCT.md).

## Contributor License Agreement

The first time you open a pull request, a bot asks you to sign the
[Contributor License Agreement](CLA.md). Sign by posting this comment on the
pull request:

> I have read the CLA Document and I hereby sign the CLA

You only sign once; it covers your later pull requests too. The CLA lets the
project offer a commercially licensed cloud edition (the `ee/` directory)
alongside the AGPL-3.0 community edition. You keep the copyright in your work.

Contributions to `ee/` are accepted under the same CLA.

## Development

Setup is in the [README](README.md#development). Before opening a pull
request:

```sh
pnpm lint
pnpm exec next typegen && pnpm exec tsc --noEmit
pnpm test
```

CI runs the same checks on every pull request (`.github/workflows/ci.yml`),
with the integration tests against a fresh Postgres.

Integration tests need a Postgres `DATABASE_URL`; a local
`docker run -e POSTGRES_PASSWORD=dev -p 5432:5432 postgres:17` is enough
(run `pnpm exec drizzle-kit migrate` against it first).

Changes to the database schema need a migration: edit `lib/db/schema.ts`, then
`pnpm exec drizzle-kit generate`, and commit the generated SQL.

## Pull requests

- Keep each pull request to one change, with a description of what it does
  and how you tested it.
- Add or update tests for behaviour changes.
- Community-edition code must not import from `ee/` directly; go through the
  seams in `lib/edition.ts`, `lib/entitlements.ts` and `lib/paywall.ts` (see
  [`ee/README.md`](ee/README.md)).
