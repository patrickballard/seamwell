import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Patchbay",
  description: "Local cockpit for Claude Code and Codex threads",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
