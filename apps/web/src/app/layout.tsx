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
  "Glint is a private, on-device AI companion at your cursor. Hold Fn and click to ask about selected text, files or your screen, and watch the result in the notch.";

export const metadata: Metadata = {
  metadataBase: new URL("https://glint.saurabhsen.com"),
  title: {
    default: "Glint: private, on-device AI at your cursor",
    template: "%s · Glint",
  },
  description,
  applicationName: "Glint",
  openGraph: {
    type: "website",
    siteName: "Glint",
    title: "Glint: private, on-device AI at your cursor",
    description,
    url: "/",
  },
  twitter: {
    card: "summary",
    title: "Glint: private, on-device AI at your cursor",
    description,
  },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#fbfbfd" },
    { media: "(prefers-color-scheme: dark)", color: "#09090f" },
  ],
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}>
      <body className="flex min-h-full flex-col bg-bg font-sans text-fg">{children}</body>
    </html>
  );
}
