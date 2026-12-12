import type { Metadata } from "next";
import "./globals.css";
export const metadata: Metadata = { title: "Kairo — Agent Runtime", description: "Open-source BYOK-first multi-agent runtime" };
export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) { return <html lang="en"><body>{children}</body></html>; }
