// Placeholder for the R2-backed store (SPEC §4). Not wired up in P0 — built
// when revisions storage crosses the §4 trigger (~50 GB) or binary
// attachments land. Uses @aws-sdk/client-s3 against the R2 endpoint so the
// code stays portable across S3-compatible stores.
export {};
