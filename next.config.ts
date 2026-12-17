import type { NextConfig } from "next";

// STATIC_EXPORT=1 (pnpm build:static): plain HTML/JS for S3 + CloudFront. The API runs in Lambda; route handlers
// (*.ts in app/) are left out of the export via pageExtensions. Dynamic URLs (/u/<id>, /u/<id>/app/<appid>,
// /app/<appid>) map onto the /u and /game pages: by a CloudFront Function in AWS, by rewrites in dev.
const isExport = process.env.STATIC_EXPORT === "1";

const nextConfig: NextConfig = isExport
  ? { output: "export", trailingSlash: false, pageExtensions: ["tsx", "jsx"], images: { unoptimized: true } }
  : {
      async rewrites() {
        return [
          { source: "/u/:steamId(\\d{17})", destination: "/u" },
          { source: "/u/:steamId(\\d{17})/app/:appid(\\d+)", destination: "/game" },
          { source: "/app/:appid(\\d+)", destination: "/game" },
        ];
      },
    };

export default nextConfig;
