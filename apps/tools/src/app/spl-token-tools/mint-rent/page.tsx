import type { Metadata } from "next";
import { MintRentCheck } from "./_components/mint-rent-check";

export const metadata: Metadata = {
  title: "Check a mint's excess rent | BlastTools",
  description:
    "Paste a Solana token's mint address to see how much excess rent the mint account holds and which wallet can reclaim it.",
};

export default function MintRentPage() {
  return (
    <div className="mx-auto w-[min(100%,var(--breakpoint-md))] bg-white px-4 pb-6 sm:rounded-lg sm:p-6 sm:shadow-sm">
      <h1 className="font-display text-3xl font-semibold">
        Check a mint&apos;s rent
      </h1>
      <div className="mt-4 max-w-prose space-y-2 text-pretty text-gray-500">
        <p>
          A token&apos;s mint account holds a SOL deposit (rent), like every
          account on Solana. An account can have more than the minimum required
          rent, e.g. due to rent reduction or because of accidental transfers to
          the account itself. Since{" "}
          <a
            href="https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0266-efficient-token-program.md"
            target="_blank"
            rel="noopener noreferrer"
            className="text-indigo-600 hover:text-indigo-800"
          >
            SIMD-0266
          </a>
          , an instruction for withdrawing excess SOL that&apos;s deposited in
          an account has been introduced.
        </p>
        <p>
          Paste a mint address to see if there is any excess, and who is able to
          take it back.
        </p>
      </div>
      <MintRentCheck />
    </div>
  );
}
