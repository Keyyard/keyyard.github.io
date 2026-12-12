export const reactStrictMode = false;
export const productionBrowserSourceMaps = true;
import createBundleAnalyzer from "@next/bundle-analyzer";

const withBundleAnalyzer = createBundleAnalyzer({
  enabled: process.env.ANALYZE === "true",
});

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
];

export default withBundleAnalyzer({
  // Let phones on the local network load dev assets (npm run dev, then http://<your-LAN-IP>:3000)
  allowedDevOrigins: ["192.168.*.*", "10.*.*.*", "*.local"],
  eslint: {
    ignoreDuringBuilds: true,
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: securityHeaders,
      },
    ];
  },
  async redirects() {
    return [
      {
        source: "/discord",
        destination: "https://discord.gg/s2VfQr69uz",
        permanent: false,
      },
    ];
  },
});
