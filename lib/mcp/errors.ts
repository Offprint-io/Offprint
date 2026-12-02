// Tool-facing errors (SPEC §7): every error tells the agent what to do next,
// in prose. Identical wording for every client — never model-specific (G9).

export type ToolErrorCode =
  | "not_found"
  | "forbidden"
  | "revision_conflict"
  | "quota_exceeded"
  | "invalid_input";

export class ToolError extends Error {
  readonly code: ToolErrorCode;
  readonly extra: Record<string, unknown>;

  constructor(
    code: ToolErrorCode,
    message: string,
    extra: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "ToolError";
    this.code = code;
    this.extra = extra;
  }

  toResponse(): Record<string, unknown> {
    return { error: this.code, message: this.message, ...this.extra };
  }
}
