// Content storage indirection (SPEC §4): head content stays in Postgres,
// historical revisions can move to R2 later with no schema change. Reads and
// writes go through this interface and never care which side a row landed on.

export type ContentKey = {
  documentId: string;
  revision: number;
};

// Mirrors the revisions one_content_location CHECK: exactly one side is set.
export type ContentRef =
  | { contentInline: string; storageKey: null }
  | { contentInline: null; storageKey: string };

export interface ContentStore {
  // Returns the ref the caller persists on the revision row. The Postgres
  // implementation does no I/O here — content commits transactionally with
  // the row itself.
  put(key: ContentKey, markdown: string): Promise<ContentRef>;
  get(ref: ContentRef): Promise<string>;
  delete(refs: ContentRef[]): Promise<void>;
}

export { postgresContentStore as contentStore } from "./postgres";
