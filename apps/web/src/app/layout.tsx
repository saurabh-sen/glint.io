import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

const description =
  "Glint is an AI agent for your Mac. Press ⌥Space and tell it what to do: it opens apps, clicks, types and finds files with its own cursor, and asks before anything risky. Runs on a local model or your own API key.";

export const metadata: Metadata = {
  metadataBase: new URL("https://glint.saurabhsen.com"),
  title: {
    default: "Glint: tell your Mac what to do",
    template: "%s · Glint",
  },
  description,
  applicationName: "Glint",
  openGraph: {
    type: "website",
    siteName: "Glint",
    title: "Glint: tell your Mac what to do",
    description,
    url: "/",
  },
  twitter: {
    card: "summary",
    title: "Glint: tell your Mac what to do",
    description,
  },
};

export const viewport: Viewport = {
  themeColor: "#0b1012",
  colorScheme: "dark",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}>
      <body className="flex min-h-full flex-col bg-bg font-sans text-fg">{children}</body>
    </html>
  );
}
