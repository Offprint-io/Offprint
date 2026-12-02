import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The Docker image (Dockerfile) builds a self-contained server. Vercel
  // builds don't set this.
  ...(process.env.BUILD_STANDALONE === "1" ? { output: "standalone" } : {}),
  // Keep dev captures clean for design review; has no production effect.
  devIndicators: false,
  // Don't advertise the framework in every response.
  poweredByHeader: false,
  // The guide share cards render on request and read these fonts from disk;
  // make sure they ship with that function (the root card renders at build).
  outputFileTracingIncludes: {
    "/og/guide/\\[slug\\]": ["./assets/fonts/*.ttf"],
  },
};

export default nextConfig;
