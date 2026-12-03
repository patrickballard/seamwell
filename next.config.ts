import type { NextConfig } from "next";

const config: NextConfig = {
  // The fake-agent test server builds into its own folder, so it can run alongside the real app
  // (Next.js allows one dev server per build folder).
  distDir: process.env.SEAMWELL_DIST_DIR || ".next",
  // `npm run package` builds a self-contained server for the published `seamwell` command.
  output: process.env.SEAMWELL_PACKAGE === "1" ? "standalone" : undefined,
  // Seamwell shows no optimised images, so the packaged server doesn't need sharp's native binaries
  // (which are per-platform and would break a package built on one OS and run on another).
  images: { unoptimized: true },
  outputFileTracingExcludes: { "*": ["node_modules/sharp/**", "node_modules/@img/**"] },
  devIndicators: false,
  // Another site could load Seamwell in a hidden frame and trick you into clicking its buttons.
  async headers() {
    // The exceptions are an app's host and frame pages, which Seamwell shows in frames (they set their own policies).
    return [
      {
        source: "/:path((?!api/apps/[a-z0-9]+/(?:frame|host)$).*)",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          // Seamwell's pages frame nothing but its own app host pages.
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'; frame-src 'self'" },
        ],
      },
    ];
  },
};

export default config;
