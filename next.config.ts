import { resolve } from "node:path";
import type { NextConfig } from "next";
import { PHASE_DEVELOPMENT_SERVER } from "next/constants";
import createNextIntlPlugin from "next-intl/plugin";
import { withPostHogConfig } from "@posthog/nextjs-config";

const nextConfig: NextConfig = {
  webpack(config) {
    if (config.cache?.type === "filesystem") {
      // pnpm patches change dependency code without changing its package version.
      config.cache.buildDependencies ??= {};
      config.cache.buildDependencies.pnpmLockfile = [
        resolve(config.context, "pnpm-lock.yaml"),
      ];
    }
    return config;
  },
  images: {
    remotePatterns: [
      {
        protocol: "https",
        hostname: "images.unsplash.com",
        port: "",
        pathname: "/**",
      },
      {
        protocol: "https",
        hostname: "*.convex.cloud",
        port: "",
        pathname: "/api/storage/**",
      },
      {
        protocol: "https",
        hostname: "img.clerk.com",
      },
      {
        protocol: "https",
        hostname: "images.clerk.dev",
      },
    ],
  },
};

const withNextIntl = createNextIntlPlugin("./i18n/request.ts");

function config(phase: string): NextConfig {
  return withNextIntl({
    ...nextConfig,
    distDir: phase === PHASE_DEVELOPMENT_SERVER ? ".next-dev" : ".next",
    experimental: {
      // Keep parallel dev CLIs from competing for terminal input.
      agentUpgrade: phase === PHASE_DEVELOPMENT_SERVER ? false : "security",
    },
  });
}

// Keep PostHog outermost: Next.js invokes its returned config function only once.
// Development and builds without private credentials do not upload source maps.
export default process.env.NODE_ENV === "production" &&
process.env.POSTHOG_API_KEY &&
process.env.POSTHOG_PROJECT_ID
  ? withPostHogConfig(config, {
      personalApiKey: process.env.POSTHOG_API_KEY,
      projectId: process.env.POSTHOG_PROJECT_ID,
      host: process.env.NEXT_PUBLIC_POSTHOG_HOST,
      sourcemaps: { enabled: true, deleteAfterUpload: true },
    })
  : config;
