"use client";

import { TokenAvatar } from "@/app/spl-token-tools/reclaim-rent/_components/token-avatar";
import { Badge } from "@/components/badge";
import {
  DescriptionDetails,
  DescriptionList,
  DescriptionTerm,
} from "@/components/description-list";
import { useAppRpc } from "@/connector/app-rpc";
import { trackToolAttempt } from "@/lib/analytics";
import { compress, lamportsToSolString } from "@/lib/solana/common";
import {
  useMintRent,
  type MintRentResult,
} from "@/state/queries/use-mint-rent";
import type { MintRentCheck as Check } from "@blastctrl/rent-reclaimer";
import { Button, SpinnerIcon } from "@blastctrl/ui";
import { useConnector } from "@solana/connector/react";
import { isAddress } from "@solana/kit";
import { useState } from "react";
import type { CheckedMint } from "./mint-rent-account";
import { MintRentReclaim } from "./mint-rent-reclaim";
import { AddressLine, MintRentReclaimer } from "./mint-rent-reclaimer";

/**
 * The form and what it found: paste a mint address, see what the mint holds
 * above the rent-exempt minimum and who is able to withdraw it. Read-only,
 * on whichever cluster is active, with or without a wallet.
 */
export function MintRentCheck() {
  const { account } = useConnector();
  const { network } = useAppRpc();
  const [input, setInput] = useState("");
  const [inputError, setInputError] = useState<string | null>(null);
  /** The address being looked at; the result below belongs to it. */
  const [mint, setMint] = useState("");
  const { data, isFetching, isError, refetch } = useMintRent(mint);

  const check = (value: string) => {
    const trimmed = value.trim();
    if (!isAddress(trimmed)) {
      setInputError(
        "That isn't a Solana address. Paste the mint address in full.",
      );
      return;
    }
    setInputError(null);
    trackToolAttempt();
    // The same address again is a request to look again.
    if (trimmed === mint) void refetch();
    else setMint(trimmed);
  };

  const error =
    inputError ??
    (isError && !isFetching
      ? "Couldn't load that account. Try again in a moment."
      : null);

  return (
    <>
      <form
        className="mt-6 flex flex-col gap-2 sm:flex-row"
        onSubmit={(e) => {
          e.preventDefault();
          check(input);
        }}
      >
        <label htmlFor="mint-rent-address" className="sr-only">
          Mint address
        </label>
        <input
          id="mint-rent-address"
          value={input}
          onChange={(e) => {
            setInput(e.target.value);
            setInputError(null);
          }}
          placeholder="Mint address"
          autoComplete="off"
          spellCheck={false}
          aria-invalid={!!inputError}
          aria-describedby={error ? "mint-rent-error" : undefined}
          className="grow rounded-lg border border-zinc-300 bg-white px-3 py-2 font-mono text-sm placeholder:font-sans placeholder:text-gray-500 focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 focus:outline-hidden"
        />
        <Button
          type="submit"
          color="indigo"
          disabled={isFetching || !input.trim()}
        >
          {isFetching && <SpinnerIcon className="size-4 animate-spin" />}
          {isFetching ? "Checking" : "Check mint"}
        </Button>
      </form>

      {error && (
        <p
          id="mint-rent-error"
          role="alert"
          className="mt-3 text-sm text-red-700"
        >
          {error}
        </p>
      )}

      <div aria-live="polite">
        {data && !isError && (
          <div className="mt-6 border-t border-zinc-200 pt-6">
            {data.check.status === "mint" ? (
              <MintResult
                mint={data.check}
                token={data.token}
                wallet={account}
                network={network}
              />
            ) : (
              <NotAMint
                check={data.check}
                address={mint}
                network={network}
                onCheck={(other) => {
                  setInput(other);
                  check(other);
                }}
              />
            )}
          </div>
        )}
      </div>
    </>
  );
}

function NotAMint({
  check,
  address,
  network,
  onCheck,
}: {
  check: Exclude<Check, { status: "mint" }>;
  address: string;
  network: string;
  onCheck: (mint: string) => void;
}) {
  if (check.status === "not-found") {
    return (
      <p className="max-w-prose text-sm text-zinc-600">
        There is no account at {compress(address, 4)} on {network}. Check the
        address, and that the network in the menu is the one the token lives on.
      </p>
    );
  }

  if (check.tokenAccountMint) {
    const { tokenAccountMint } = check;
    return (
      <div className="space-y-3 text-sm text-zinc-600">
        <p className="max-w-prose">
          {compress(address, 4)} is a token account, not a mint. It holds tokens
          of this mint:
        </p>
        <AddressLine address={tokenAccountMint} kind="token" />
        <Button outline onClick={() => onCheck(tokenAccountMint)}>
          Check that mint
        </Button>
      </div>
    );
  }

  return (
    <p className="max-w-prose text-sm text-zinc-600">
      {compress(address, 4)} isn&apos;t a token mint. Paste the address of the
      token itself, the one explorers show as the token address, rather than a
      wallet or a token account.
    </p>
  );
}

function MintResult({
  mint,
  token,
  wallet,
  network,
}: {
  mint: CheckedMint;
  token: MintRentResult["token"];
  wallet: string | null;
  network: string;
}) {
  const hasExcess = mint.excess > 0;
  const sol = (lamports: number) => `${lamportsToSolString(lamports)} SOL`;

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        {/* Without an image the circle keeps its tint but stays empty. */}
        <TokenAvatar
          symbol={token.symbol || mint.address}
          image={token.image}
          muted={false}
          initials={false}
        />
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h2 className="font-medium text-zinc-900">
              {token.name || compress(mint.address, 4)}
            </h2>
            {token.symbol && (
              <span className="text-sm text-zinc-500">{token.symbol}</span>
            )}
            <Badge color="zinc">
              {mint.program === "token" ? "Token" : "Token-2022"}
            </Badge>
          </div>
          <AddressLine address={mint.address} kind="token" />
        </div>
      </div>

      <div className="rounded-md bg-zinc-50 p-4">
        <div className="text-sm text-zinc-500">Excess SOL</div>
        <div className="mt-1 font-display text-2xl font-semibold text-zinc-900 tabular-nums">
          {hasExcess ? sol(mint.excess) : "None"}
        </div>
        <p className="mt-1 max-w-prose text-sm text-zinc-600">
          {hasExcess
            ? "This is what the mint holds above what its size requires. Withdrawing it leaves the mint and every token of it as they are."
            : "This mint holds no more than its size requires, so there is nothing to take back."}
        </p>
        <MintRentReclaim
          // What a reclaim has to say belongs to one mint on one network.
          key={`${mint.address} ${network}`}
          mint={mint}
          token={token}
          wallet={wallet}
        />
      </div>

      <DescriptionList>
        <DescriptionTerm>Mint account holds</DescriptionTerm>
        <DescriptionDetails className="tabular-nums">
          {sol(mint.lamports)}
        </DescriptionDetails>
        <DescriptionTerm>
          Minimum for its {mint.dataLength} bytes
        </DescriptionTerm>
        <DescriptionDetails className="tabular-nums">
          {sol(mint.minimum)}
        </DescriptionDetails>
      </DescriptionList>

      <section aria-labelledby="mint-rent-reclaimer-heading">
        <h3
          id="mint-rent-reclaimer-heading"
          className="text-sm font-semibold text-zinc-900"
        >
          {hasExcess ? "Who can reclaim it" : "Who could reclaim from it"}
        </h3>
        <div className="mt-2 max-w-prose space-y-3 text-sm text-zinc-600">
          <MintRentReclaimer reclaimer={mint.reclaimer} wallet={wallet} />
        </div>
      </section>
    </div>
  );
}
