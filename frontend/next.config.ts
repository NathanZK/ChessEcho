import type { NextConfig } from "next";

const demo = process.env.NEXT_PUBLIC_DEMO_MODE === "true";

const nextConfig: NextConfig = {
  // Always defined, so the bundler sees a constant and leaves the demo's data out of the normal build.
  env: { NEXT_PUBLIC_DEMO_MODE: String(demo) },
  // The static demo (#890) is exported under the Pages base path; trailing slashes give each route an index.html,
  // since GitHub Pages cannot rewrite `/login` to `login.html`.
  ...(demo ? { output: "export", basePath: process.env.NEXT_PUBLIC_BASE_PATH || undefined, trailingSlash: true } : {}),
};

export default nextConfig;
