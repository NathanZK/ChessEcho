import type { NextConfig } from "next";

const demo = process.env.NEXT_PUBLIC_DEMO_MODE === "true";
// The desktop build: `NEXT_PUBLIC_DESKTOP_MODE=true npm run build` exports the app to `out/`, which the backend
// serves at the site root beside its API (see `src/desktop/desktopMode.ts`).
const desktop = process.env.NEXT_PUBLIC_DESKTOP_MODE === "true";
if (demo && desktop) {
  throw new Error("NEXT_PUBLIC_DEMO_MODE and NEXT_PUBLIC_DESKTOP_MODE cannot both be true: build one or the other.");
}

const nextConfig: NextConfig = {
  // Always defined, so the bundler sees constants: only the demo build carries the demo's data, and only the normal
  // build names a backend on another origin.
  env: { NEXT_PUBLIC_DEMO_MODE: String(demo), NEXT_PUBLIC_DESKTOP_MODE: String(desktop) },
  // The static demo (#890) is exported under the Pages base path; trailing slashes give each route an index.html,
  // since GitHub Pages cannot rewrite `/login` to `login.html`.
  ...(demo ? { output: "export", basePath: process.env.NEXT_PUBLIC_BASE_PATH || undefined, trailingSlash: true } : {}),
  // The desktop export is the demo's export without a base path.
  ...(desktop ? { output: "export", trailingSlash: true } : {}),
};

export default nextConfig;
