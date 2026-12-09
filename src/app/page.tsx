import { redirect } from "next/navigation";
import { isServerConfigured } from "@/lib/env";

export const dynamic = "force-dynamic";

export default function HomePage() {
  redirect(isServerConfigured() ? "/overview" : "/setup");
}
