import type { Metadata } from "next";
import { OutboxView } from "@/components/admin/outbox";

export const metadata: Metadata = { title: "Dev outbox" };

export default function OutboxPage() {
  return <OutboxView />;
}
