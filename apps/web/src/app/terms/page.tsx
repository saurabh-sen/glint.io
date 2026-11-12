import type { Metadata } from "next";
import { SimplePage } from "@/components/landing/chrome";

export const metadata: Metadata = { title: "Terms of service" };

export default function TermsPage() {
  return (
    <SimplePage title="Terms of service">
      <p className="rounded-lg border border-warn/40 bg-warn/5 px-3 py-2 text-sm">Placeholder: the full terms will be published before the public launch.</p>
      <ul className="list-disc space-y-2 pl-5">
        <li>Glint is in Beta. Features may change and things may break; keep backups of important files.</li>
        <li>The On-device plan includes a 7-day free trial per account and device, then requires a paid subscription.</li>
        <li>On the Bring your own key plan you are responsible for your provider account and its charges.</li>
        <li>Don&apos;t use Glint to break the law or other people&apos;s rights.</li>
      </ul>
    </SimplePage>
  );
}
