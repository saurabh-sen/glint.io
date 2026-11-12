import type { Metadata } from "next";
import { SimplePage } from "@/components/landing/chrome";

export const metadata: Metadata = { title: "Privacy policy" };

export default function PrivacyPage() {
  return (
    <SimplePage title="Privacy policy">
      <p className="rounded-lg border border-warn/40 bg-warn/5 px-3 py-2 text-sm">Placeholder: the full policy will be published before the public launch.</p>
      <h2 className="pt-4 text-lg font-semibold text-fg">The short version</h2>
      <ul className="list-disc space-y-2 pl-5">
        <li>Your prompts, selected text, files and screenshots are processed on your Mac and are never sent to Glint&apos;s servers.</li>
        <li>On the Bring your own key plan, requests go directly from your Mac to the provider you chose, under their terms.</li>
        <li>We store your email, waitlist answers, plan, licence status and device details (chip, RAM, app version).</li>
        <li>The app reports anonymous counts only: how many tasks ran, how many failed, local vs BYOK.</li>
        <li>You can unsubscribe from any email and ask us to export or delete your data at any time.</li>
      </ul>
    </SimplePage>
  );
}
