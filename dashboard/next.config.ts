import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Roblox CDN images (icons, thumbnails) are shown with plain <img>, no optimization needed
  poweredByHeader: false,
};

export default nextConfig;
