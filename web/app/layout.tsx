import type { Metadata } from "next";
import "./globals.css";
import { AiSessionProvider } from "@/lib/ai-session";

export const metadata: Metadata = {
  title: "KAIRO — AI Exam Intelligence for Students",
  description: "Turn your syllabus, previous-year papers and lecture notes into an evidence-backed, personalised exam preparation plan.",
  applicationName: "KAIRO",
  keywords: ["exam preparation", "study planner", "previous year questions", "AI learning", "university students"],
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body><AiSessionProvider>{children}</AiSessionProvider></body></html>;
}
