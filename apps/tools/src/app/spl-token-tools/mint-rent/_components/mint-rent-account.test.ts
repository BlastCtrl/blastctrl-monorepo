import { buildReclaimInstructions } from "@/app/spl-token-tools/reclaim-rent/_components/reclaim-instructions";
import { TOKEN_2022_PROGRAM_ADDRESS } from "@blastctrl/kit-extensions";
import {
  identifyTokenInstruction,
  TOKEN_PROGRAM_ADDRESS,
  TokenInstruction,
} from "@solana-program/token";
import { address, createNoopSigner } from "@solana/kit";
import { describe, expect, it } from "vitest";
import { mintAsReclaimable, type CheckedMint } from "./mint-rent-account";

const MINT = address("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
const WALLET = address("BJE5MMbqXjVwjAF7oxwPYXnTXDyspzZyt4vwenNw5ruG");
const checked = (over: Partial<CheckedMint> = {}): CheckedMint => ({
  status: "mint",
  address: MINT,
  program: "token",
  dataLength: 82,
  lamports: 1_461_600,
  minimum: 1_066_800,
  excess: 394_800,
  reclaimer: { kind: "wallet", address: WALLET },
  ...over,
});

describe("mintAsReclaimable", () => {
  it("names the mint from DAS, or from its address without it", () => {
    expect(
      mintAsReclaimable(checked(), { name: "USD Coin", symbol: "USDC" }),
    ).toMatchObject({
      id: `mint-${MINT}`,
      kind: "mint",
      address: MINT,
      mint: MINT,
      name: "USD Coin",
      symbol: "USDC",
      lamports: 1_461_600,
      minimum: 1_066_800,
    });
    expect(mintAsReclaimable(checked(), {})).toMatchObject({
      name: "EPjF...Dt1v",
      symbol: "EPj",
    });
  });

  it("builds one withdrawal signed by the wallet, to the wallet, and no fee", () => {
    const instructions = buildReclaimInstructions(
      [mintAsReclaimable(checked(), {})],
      createNoopSigner(WALLET),
      null,
      // Closing is for empty token accounts; a mint is never closed.
      true,
    );
    expect(instructions).toHaveLength(1);
    const [withdraw] = instructions;

    expect(withdraw!.programAddress).toBe(TOKEN_PROGRAM_ADDRESS);
    expect(identifyTokenInstruction(withdraw!.data!)).toBe(
      TokenInstruction.WithdrawExcessLamports,
    );
    expect(withdraw!.accounts!.map((a) => a.address)).toEqual([
      MINT,
      WALLET,
      WALLET,
    ]);
  });

  it("sends a Token-2022 mint's withdrawal to Token-2022", () => {
    const [withdraw] = buildReclaimInstructions(
      [mintAsReclaimable(checked({ program: "token-2022" }), {})],
      createNoopSigner(WALLET),
      null,
      false,
    );
    expect(withdraw!.programAddress).toBe(TOKEN_2022_PROGRAM_ADDRESS);
  });
});
