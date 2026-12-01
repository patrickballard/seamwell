import type { NextConfig } from "next";

const config: NextConfig = {
  // The fake-agent test server builds into its own folder, so it can run alongside the real app
  // (Next.js allows one dev server per build folder).
  distDir: process.env.SEAMWELL_DIST_DIR || ".next",
  devIndicators: false,
};

export default config;
