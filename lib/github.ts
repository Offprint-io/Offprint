import { unstable_cache } from "next/cache";

// The public source repository. Self-hosted deployments link to it too: the
// AGPL asks network services to point users at the source, and this is it.
export const SOURCE_REPO = "Offprint-io/Offprint";
export const SOURCE_REPO_URL = `https://github.com/${SOURCE_REPO}`;

// Star count for the landing page's GitHub link. Unauthenticated GitHub API
// (60 requests an hour per IP), so it's cached for an hour across requests.
// Returns null on any failure; callers then show the link without a number
// rather than a stale or made-up one.
async function fetchStarCount(): Promise<number | null> {
  try {
    const res = await fetch(`https://api.github.com/repos/${SOURCE_REPO}`, {
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "offprint.io",
      },
      signal: AbortSignal.timeout(2000),
      cache: "no-store",
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { stargazers_count?: unknown };
    return typeof body.stargazers_count === "number"
      ? body.stargazers_count
      : null;
  } catch {
    return null;
  }
}

export const getStarCount = unstable_cache(
  fetchStarCount,
  ["github-stars", SOURCE_REPO],
  { revalidate: 3600 },
);

// 1234 -> "1.2k", like GitHub's own buttons.
export function formatStars(n: number): string {
  if (n < 1000) return String(n);
  const k = n / 1000;
  return `${k >= 10 ? Math.round(k) : Math.round(k * 10) / 10}k`;
}
