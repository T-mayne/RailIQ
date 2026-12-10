import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";

const config: NextConfig = {
  typescript: { tsconfigPath: "tsconfig.next.json" },
  poweredByHeader: false,
  turbopack: { root: fileURLToPath(new URL(".", import.meta.url)) },
  reactStrictMode: true,
};

export default config;
