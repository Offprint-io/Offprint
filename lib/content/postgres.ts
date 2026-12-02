import type { ContentKey, ContentRef, ContentStore } from "./store";

// P0 store (SPEC §4): content lives in revisions.content_inline. put() just
// shapes the ref — the caller writes it in the same statement batch as the
// revision row, so blob-vs-row consistency failure modes don't exist here.
export const postgresContentStore: ContentStore = {
  async put(_key: ContentKey, markdown: string): Promise<ContentRef> {
    return { contentInline: markdown, storageKey: null };
  },

  async get(ref: ContentRef): Promise<string> {
    if (ref.contentInline !== null) {
      return ref.contentInline;
    }
    throw new Error(
      `content ref points at object storage (${ref.storageKey}) but no blob store is configured — see SPEC §4`,
    );
  },

  async delete(_refs: ContentRef[]): Promise<void> {
    // Inline content is deleted with its revision row; nothing to do.
  },
};
