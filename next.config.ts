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
    return [{ source: "/:path*", headers: [{ key: "X-Frame-Options", value: "DENY" }, { key: "Content-Security-Policy", value: "frame-ancestors 'none'" }] }];
  },
};

export default config;
