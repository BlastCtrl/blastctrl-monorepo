import type { ReclaimableAccount } from "@/app/spl-token-tools/reclaim-rent/_components/types";
import { compress } from "@/lib/solana/common";
import type { MintRentResult } from "@/state/queries/use-mint-rent";
import type { MintRentCheck } from "@blastctrl/rent-reclaimer";

export type CheckedMint = Extract<MintRentCheck, { status: "mint" }>;

/**
 * A checked mint as the reclaim tools know accounts, so its withdrawal is
 * built and sent by the same code as theirs.
 */
export function mintAsReclaimable(
  mint: CheckedMint,
  token: MintRentResult["token"],
): ReclaimableAccount {
  return {
    id: `mint-${mint.address}`,
    kind: "mint",
    address: mint.address,
    mint: mint.address,
    program: mint.program,
    tokenBalance: "",
    isEmpty: false,
    dataLength: mint.dataLength,
    lamports: mint.lamports,
    minimum: mint.minimum,
    name: token.name || compress(mint.address, 4),
    symbol: token.symbol || mint.address.slice(0, 3),
    image: token.image,
  };
}
