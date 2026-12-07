import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { Providers } from "@/components/Providers";
import "./globals.css";

const sans = Geist({ variable: "--font-geist-sans", subsets: ["latin"] });
const mono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

const description =
  "Bet on whole crypto trends, not single coins: memes, AI agents, dogs vs cats vs frogs, pump.fun and more. Perps priced by CoinGecko categories, played with free chips on Solana.";

export const metadata: Metadata = {
  metadataBase: new URL("https://www.thepits.fun"),
  title: "The Pit · trade crypto narratives with chips",
  description,
  openGraph: { title: "The Pit", description, url: "/", siteName: "The Pit", type: "website" },
  twitter: { card: "summary_large_image", title: "The Pit", description },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className={`${sans.variable} ${mono.variable} antialiased`}>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
