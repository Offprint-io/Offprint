// Optional embedding provider for anchoring tier 4 (SPEC §9). Goes through
// the AI Gateway's OpenAI-compatible endpoint so nothing here is
// model-specific. Without AI_GATEWAY_API_KEY the tier is skipped entirely and
// unresolved anchors orphan honestly — the safe failure mode the spike
// measured.
export async function embedTexts(texts: string[]): Promise<number[][] | null> {
  const apiKey = process.env.AI_GATEWAY_API_KEY;
  if (!apiKey || texts.length === 0) return null;

  const res = await fetch("https://ai-gateway.vercel.sh/v1/embeddings", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: process.env.EMBEDDINGS_MODEL ?? "openai/text-embedding-3-small",
      input: texts,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) return null;

  const data = (await res.json()) as {
    data?: Array<{ index: number; embedding: number[] }>;
  };
  if (!data.data || data.data.length !== texts.length) return null;
  const out: number[][] = new Array(texts.length);
  for (const item of data.data) out[item.index] = item.embedding;
  return out;
}
