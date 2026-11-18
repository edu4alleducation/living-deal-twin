import Link from "next/link";

import { DealReadout } from "@/components/deal-readout";
import { getFirstDeal, type DealDetail } from "@/lib/api";
import { brand, copy } from "@/lib/copy";

export const dynamic = "force-dynamic";
export const revalidate = 0;

function MessageState({ empty = false }: { empty?: boolean }) {
  return (
    <main className="grid min-h-screen place-items-center bg-[#071012] px-6 text-slate-100">
      <section className="w-full max-w-xl rounded-3xl border border-white/[0.09] bg-[#0b1b1d] p-8 shadow-2xl shadow-black/20 sm:p-10">
        <p className="text-xs uppercase tracking-[0.2em] text-teal-200/70">{brand.name} · {copy.phaseLabel}</p>
        <h1 className="mt-5 text-2xl font-semibold text-white">{empty ? copy.emptyTitle : copy.unavailableTitle}</h1>
        <p className="mt-4 text-sm leading-7 text-slate-300">{empty ? copy.emptyBody : copy.unavailableBody}</p>
        <Link className="mt-8 inline-flex rounded-full border border-teal-300/30 bg-teal-300/10 px-4 py-2 text-sm font-medium text-teal-100 transition hover:bg-teal-300/20" href="/">
          {copy.reload}
        </Link>
      </section>
    </main>
  );
}

async function loadDeal(): Promise<DealDetail | null | undefined> {
  try {
    return await getFirstDeal();
  } catch {
    return undefined;
  }
}

export default async function HomePage() {
  const deal = await loadDeal();
  if (deal === undefined) return <MessageState />;
  return deal ? <DealReadout deal={deal} /> : <MessageState empty />;
}
