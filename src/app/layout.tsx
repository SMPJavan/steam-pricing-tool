import type { Metadata, Viewport } from "next";
import { cookies, headers } from "next/headers";
import Link from "next/link";
import { DEFAULT_REGION, SUPPORTED_COUNTRIES } from "@/domain/regions";
import type { Region } from "@/domain/types";
import { REGION_COOKIE, type RegionSource } from "@/lib/region";
import { regionForRequest } from "@/lib/request-region";
import GameSearch from "@/components/GameSearch";
import RegionSelector from "@/components/RegionSelector";
import "./globals.css";

export const metadata: Metadata = {
  title: "Steam Pricing Tool",
  description: "Your Steam wishlist with Steam and key-reseller price history side by side.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ffffff" },
    { media: "(prefers-color-scheme: dark)", color: "#171a21" },
  ],
};

async function currentRegion(): Promise<{ region: Region; source: RegionSource }> {
  try {
    const cookieStore = await cookies();
    return await regionForRequest({ cookie: cookieStore.get(REGION_COOKIE)?.value, headers: await headers() });
  } catch {
    return { region: DEFAULT_REGION, source: "default" };
  }
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const { region, source } = await currentRegion();
  const supported = Object.entries(SUPPORTED_COUNTRIES).map(([country, currency]) => ({ country, currency }));
  return (
    <html lang="en">
      <body>
        <header className="site-header">
          <div className="inner">
            <Link href="/" className="brand">
              Steam Pricing Tool
            </Link>
            <GameSearch />
            <RegionSelector current={region} source={source} supported={supported} />
          </div>
        </header>
        <main>{children}</main>
        <footer className="site-footer">
          <div className="inner">
            <span>
              Price data from{" "}
              <a href="https://isthereanydeal.com/" target="_blank" rel="noopener noreferrer">
                IsThereAnyDeal
              </a>{" "}
              and{" "}
              <a href="https://www.allkeyshop.com/" target="_blank" rel="noopener noreferrer">
                AllKeyShop
              </a>
              . Not affiliated with Valve, IsThereAnyDeal, AllKeyShop or Loaded.
            </span>
            <span>Personal use only.</span>
          </div>
        </footer>
      </body>
    </html>
  );
}
