import type { Metadata, Viewport } from "next";
import { Almendra, UnifrakturMaguntia } from "next/font/google";
import "./globals.css";

const gothicDisplay = UnifrakturMaguntia({
  weight: "400",
  subsets: ["latin"],
  variable: "--font-gothic-display",
  display: "swap",
});

const gothicBody = Almendra({
  weight: ["400", "700"],
  subsets: ["latin"],
  variable: "--font-gothic-body",
  display: "swap",
});

export const metadata: Metadata = {
  title: "CEnT@HOME Monitor",
  description: "Private CISIA CEnT@HOME booking calendar availability monitor",
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${gothicDisplay.variable} ${gothicBody.variable}`}
    >
      <body className="polimi-sketch-backdrop min-h-dvh text-rose-950 antialiased selection:bg-pink-300 selection:text-rose-950">
        {children}
      </body>
    </html>
  );
}
