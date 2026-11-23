import type { Metadata } from "next";
import { DemoApp } from "@/app/_components/product/DemoApp";
import { DEMO_RESULT, DEMO_RUNS } from "@/lib/demo";

export const metadata: Metadata = {
  title: "Sightline demo — sample data",
  description: "Explore Sightline's AI FinOps dashboard on sample data. No AWS calls.",
};

/**
 * Public demo: the app UI on static fixture data only.
 * `/demo?embed=1` hides the marketing header and footer (clean app view for
 * screenshots and embeds); the sample-data banner always stays.
 */
export default async function DemoPage({
  searchParams,
}: {
  searchParams: Promise<{ embed?: string | string[] }>;
}) {
  const { embed } = await searchParams;
  const clean = embed === "1" || embed === "true";
  return (
    <main id="main" className={clean ? "demo-page demo-embed" : "demo-page"}>
      <DemoApp result={DEMO_RESULT} runs={DEMO_RUNS} />
    </main>
  );
}
