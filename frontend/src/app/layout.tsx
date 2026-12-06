import type { Metadata } from "next";
import { JetBrains_Mono, Plus_Jakarta_Sans } from "next/font/google";
import localFont from "next/font/local";
import "./globals.css";
import { DemoNotice } from "@/demo/DemoNotice";
import { isDemo } from "@/demo/demoMode";
import { DESKTOP_MODE } from "@/desktop/desktopMode";
import { EngineNotice } from "@/desktop/EngineNotice";

// Fonts are bundled with the app, so no page requests Google Fonts. Tailwind reads these variables in globals.css.
const plusJakartaSans = Plus_Jakarta_Sans({ subsets: ["latin"], variable: "--font-plus-jakarta-sans", display: "swap" });
const jetBrainsMono = JetBrains_Mono({ subsets: ["latin"], variable: "--font-jetbrains-mono", display: "swap" });
// A subset of Material Symbols Outlined holding the icons the app uses (from fonts.googleapis.com/css2 with icon_names=).
// A new icon name needs the file regenerated with that name added, or it renders as its ligature text.
const materialSymbols = localFont({
  src: "./fonts/MaterialSymbolsOutlined.woff2",
  variable: "--font-material-symbols",
  weight: "100 700",
  display: "block",
  adjustFontFallback: false,
  fallback: [],
});

export const metadata: Metadata = {
  title: "ChessProbe",
  description: "Recurring chess weaknesses analysis and practice",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html
      lang="en"
      className={`dark h-full antialiased ${plusJakartaSans.variable} ${jetBrainsMono.variable} ${materialSymbols.variable}`}
    >
      <body className="min-h-full flex flex-col bg-surface text-on-surface selection:bg-primary-container selection:text-on-primary-container">
        {isDemo && <DemoNotice />}
        {DESKTOP_MODE && <EngineNotice />}
        {children}
      </body>
    </html>
  );
}
