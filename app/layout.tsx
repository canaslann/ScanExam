import type { Metadata } from "next";
import "./globals.css";
import { AppThemeProvider } from "@/components/theme-controls";

export const metadata: Metadata = {
  title: "Scan Exam",
  description: "Sınav kâğıtlarının üst bölümünü okuyup kontrollü biçimde Excel'e aktaran mobil uygulama.",
  icons: {
    // The version makes browsers drop the previously cached (blue) icon.
    icon: "/favicon.svg?v=2",
    shortcut: "/favicon.svg?v=2",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="tr" suppressHydrationWarning>
      <body className="antialiased"><AppThemeProvider>{children}</AppThemeProvider></body>
    </html>
  );
}
