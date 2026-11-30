import { Badge } from "@/components/badge";
import useQueryContext from "@/state/use-query-context";
import type { MintReclaimer } from "@blastctrl/rent-reclaimer";
import { CopyButton, Link } from "@blastctrl/ui";
import { ArrowTopRightOnSquareIcon } from "@heroicons/react/20/solid";
import type { ReactNode } from "react";

/** A full address that copies on click, with a link to it on the explorer. */
export function AddressLine({
  address,
  kind = "account",
  children,
}: {
  address: string;
  /** Solscan's page for it: mints get the token page. */
  kind?: "account" | "token";
  /** Shown after the address, e.g. a badge. */
  children?: ReactNode;
}) {
  const { fmtUrlWithCluster } = useQueryContext();
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <CopyButton
        clipboard={address}
        className="text-left font-mono text-xs break-all text-zinc-700 hover:text-zinc-950"
      >
        {({ copied }) => (
          <>
            {address}
            <span className="sr-only" aria-live="polite">
              {copied ? " Copied" : ""}
            </span>
            {copied && (
              <span aria-hidden="true" className="ml-2 font-sans text-zinc-500">
                Copied
              </span>
            )}
          </>
        )}
      </CopyButton>
      <a
        href={fmtUrlWithCluster(`https://solscan.io/${kind}/${address}`)}
        target="_blank"
        rel="noopener noreferrer"
        className="text-zinc-400 hover:text-indigo-600"
      >
        <ArrowTopRightOnSquareIcon className="size-4" aria-hidden="true" />
        <span className="sr-only">View on Solscan</span>
      </a>
      {children}
    </span>
  );
}

/**
 * Who has to sign to withdraw a mint's excess, in words. `wallet` is the
 * connected wallet, to point out when it is that signer.
 */
export function MintRentReclaimer({
  reclaimer,
  wallet,
  hasExcess,
}: {
  reclaimer: MintReclaimer;
  wallet: string | null;
  hasExcess: boolean;
}) {
  const yours = <Badge color="green">Your connected wallet</Badge>;

  switch (reclaimer.kind) {
    case "wallet": {
      const isYours = reclaimer.address === wallet;
      return (
        <>
          <p>
            Only the mint authority, which is a regular wallet. Nobody else can
            sign the withdrawal.
          </p>
          <AddressLine address={reclaimer.address}>
            {isYours && yours}
          </AddressLine>
          {isYours && hasExcess && (
            <p>
              To take it back, open{" "}
              <Link
                href="/spl-token-tools/reclaim-rent"
                className="text-indigo-600 hover:text-indigo-800"
              >
                Reclaim excess rent
              </Link>
              , check your accounts, and add this mint by address under
              Customize.
            </p>
          )}
        </>
      );
    }

    case "multisig":
      return (
        <>
          <p>
            The mint authority is a token program multisig.{" "}
            {reclaimer.threshold} of its {reclaimer.signers.length}{" "}
            {reclaimer.threshold === 1 ? "signers has" : "signers have"} to sign
            the withdrawal, in the same transaction.
          </p>
          <div>
            <div className="text-xs text-zinc-500">Multisig</div>
            <AddressLine address={reclaimer.address} />
          </div>
          <div>
            <div className="text-xs text-zinc-500">Signers</div>
            <ul className="space-y-1">
              {reclaimer.signers.map((signer) => (
                <li key={signer}>
                  <AddressLine address={signer}>
                    {signer === wallet && yours}
                  </AddressLine>
                </li>
              ))}
            </ul>
          </div>
        </>
      );

    case "program":
      return (
        <>
          {reclaimer.owner === null ? (
            <p>
              The mint authority is a program-derived address with nothing
              stored at it, which is what a multisig vault (a Squads vault, for
              example) or a protocol&apos;s signing address looks like. No
              wallet can sign for it directly: the withdrawal has to go through
              the program that controls it.
            </p>
          ) : reclaimer.offCurve ? (
            <p>
              The mint authority is an account of another program, not a wallet.
              No wallet can sign for it: only that program can, if it has a way
              to make this withdrawal.
            </p>
          ) : (
            <p>
              The mint authority is an account owned by another program, not a
              regular wallet. It can only sign if somebody still holds the
              keypair it was created with.
            </p>
          )}
          <AddressLine address={reclaimer.address} />
          {reclaimer.owner && (
            <div>
              <div className="text-xs text-zinc-500">Owned by the program</div>
              <AddressLine address={reclaimer.owner} />
            </div>
          )}
        </>
      );

    case "mint-keypair":
      return reclaimer.offCurve ? (
        <p>
          Nobody with a wallet. This mint has no mint authority, and its address
          is program-derived, so it never had a keypair. Only the program that
          created the mint could sign for it.
        </p>
      ) : (
        <p>
          Only whoever still holds the keypair this mint was created with. The
          mint has no mint authority, and in that case the token program lets
          the mint account sign for itself. No wallet can stand in for it.
        </p>
      );
  }
}
