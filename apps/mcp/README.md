# BlastCtrl MCP

This server lets ChatGPT check a Solana address with three read-only tools,
plus one that checks the network rather than an address:

- `analyze_rent_reclaim`: reclaimable rent, with the same account scan as
  the BlastCtrl reclaim page, from `packages/rent-reclaimer`.
- `check_token_delegations`: token accounts with an active delegate, with
  the scan of the BlastCtrl revoke delegations tool, from
  `packages/token-scans`. Links to
  https://tools.blastctrl.com/spl-token-tools/revoke-delegations.
- `check_nested_token_accounts`: token accounts owned by the wallet's
  associated token accounts, with the automatic search of the BlastCtrl
  recover nested tool, from `packages/token-scans`. Links to
  https://tools.blastctrl.com/spl-token-tools/recover-nested.
- `check_rent_reduction_status`: which of the five SIMD-0437 rent reduction
  steps are live on mainnet, when each activated, the current rent of a token
  account, and the excess an account opened before the cuts now holds. Links
  to https://reclaim.blastctrl.com and, while steps are pending, suggests
  checking again after 2026-11-09, the earliest date Agave v4.4 resumes
  mainnet feature activation.

It reads the chain with `@solana/kit`. None of the tools revokes, recovers or
reclaims anything; each reports what it found and links to the web tool,
where the user connects the wallet and acts.

The rent flow, as an example:

The flow is:

1. The user supplies a Solana address in ChatGPT.
2. ChatGPT calls `analyze_rent_reclaim` on this server.
3. The server reads mainnet account data and returns an estimate.
4. ChatGPT shows the result and a link to BlastCtrl.
5. The user opens BlastCtrl, connects the wallet, and scans again before reclaiming.

MCP is the protocol used for steps 2 and 3. ChatGPT supplies the chat interface.
The server needs no OpenAI API key. It has no wallet, private key, transaction
builder, or signing tool. It does not serve an embedded interface.

## Run locally

Use Node 24 and the repository's pnpm version. From the repository root:

```sh
pnpm install
cp apps/mcp/.env.example apps/mcp/.env
```

Edit `apps/mcp/.env`:

- Set `RPC_ENDPOINT` to an HTTPS mainnet RPC endpoint. Nothing checks the
  network, so a devnet URL would quote devnet balances as mainnet.
- Set `RECLAIM_RENT_FEE_BPS` to the website's effective service fee rate.
  For example, use `500` for 5%. Use `0` only when the website has no fee.
  The website enables the fee only when its recipient and rate are both set.
  Keep this value in sync with the website's deployment.
- Keep `HOST=127.0.0.1` for local work.

Start the server:

```sh
pnpm dev:mcp
```

The MCP URL is `http://127.0.0.1:8787/mcp`. The health URL is
`http://127.0.0.1:8787/health`.

There is no build step. The server runs from TypeScript through `tsx`, the
way the workspace packages it imports are shipped (as source):

```sh
pnpm --filter @blastctrl/mcp start
```

## Test the tool

Run the tests from the repository root:

```sh
pnpm test:mcp
pnpm -F @blastctrl/rent-reclaimer test
pnpm -F @blastctrl/token-scans test
```

The tests use RPC fixtures and an actual MCP client over local HTTP.
They do not send transactions or use an external RPC provider. The scans
themselves are tested in `packages/rent-reclaimer` and `packages/token-scans`.

For a manual test, start MCP Inspector:

```sh
pnpm dlx @modelcontextprotocol/inspector
```

In Inspector, select Streamable HTTP and use the MCP URL above. List tools.
Call `analyze_rent_reclaim` with:

```json
{ "address": "YOUR_SOLANA_ADDRESS" }
```

`check_token_delegations` and `check_nested_token_accounts` take the same
input. `check_rent_reduction_status` takes no input.

Inspector's browser origins on port 6274 are allowed. Requests from other
browser origins are rejected unless the origin matches `PUBLIC_ORIGIN`.
ChatGPT's server requests do not need browser CORS permission.

## Connect it to ChatGPT

Local HTTP tests do not connect this server to your ChatGPT account.
For a test connection, expose port 8787 through an HTTPS development tunnel:

```sh
ngrok http 8787
```

Set `PUBLIC_ORIGIN` in `.env` to that tunnel's HTTPS origin. Use no path or
trailing slash. Restart the server. This permits the public Host header.

In ChatGPT Plugins, select **Add custom MCP server**. Supply the HTTPS URL
with `/mcp` at the end. Select no authentication. Install the resulting test
plugin, enable it in a new chat, and ask:

> Check this Solana address for reclaimable rent: ADDRESS

Test a valid address, an empty address, an invalid address, and an RPC failure.
Check that ChatGPT reports the estimate as closing the empty accounts. Check that the link opens
reclaim.blastctrl.com. The link does not prefill an address; the user must
connect the address that was analyzed.

No portable plugin package is needed for this custom-server test. Public
distribution is a later step. It requires a stable HTTPS URL, plugin metadata,
domain verification, and review. The current OpenAI guidelines restrict
crypto-transfer execution. Confirm whether rent analysis and its external
reclaim link are eligible before submitting a public plugin.

## Result limits

- Mainnet only. The tool accepts an address, not an RPC URL.
- The scan covers SPL Token and Token-2022 accounts. It checks mint authority
  only for mints referenced by those accounts. It does not find every mint.
- `estimate` closes eligible empty token accounts, like reclaim.blastctrl.com
  does, and separates excess rent from the closure deposit. Accounts that
  can't close (frozen, another close authority, withheld or confidential
  Token-2022 balances) give up only their excess.
- Service fees use the existing excess-only rule, rounded down per batch.
  Network fees use the website's estimate of 5,000 lamports per transaction
  and ten accounts per batch. Wallet priority fees are not included.
- Quotes are estimates. They do not prove control of the address or support
  multisig signing. Account balances can change before the user reclaims.
- Amounts use decimal strings for integer lamports and SOL. No floating-point
  SOL calculation is needed in the client.
- The account list contains at most 20 relevant accounts. Totals include all
  scanned accounts. The result says when the displayed list is shorter.
- A scan with more than 5,000 token accounts fails with no estimate. RPC
  failures also return errors. They are not treated as zero balances.
- Each scan has a 25-second deadline. RPC requests use the same abort signal.
- Each process permits four concurrent scans and 30 scan starts per minute.
  Multiple replicas need a shared limit at the deployment boundary.
- POST bodies are limited to 16 KiB. RPC URLs and provider error details are
  not included in tool errors or startup logs.
- This first version does not use DAS metadata, a database, or persistent scans.
- Kit's RPC client does not retry on rate limits, so a 429 from the provider
  fails the scan instead of stretching it past its deadline.

For the delegation and nested account checks:

- Both cover SPL Token and Token-2022 accounts on mainnet and list at most 20
  accounts; the counts include all of them and the result says when the list
  is shorter.
- Amounts come as raw base units and, where the mint could be read, as whole
  tokens. A delegation is flagged `unlimited` at the u64 maximum and
  `coversWholeBalance` when it is at least the balance.
- The nested check only searches under the wallet's associated token
  accounts, like the web tool's automatic search, and marks an account
  recoverable when the ATA program can recover it (the parent's ATA for the
  same token program). It checks ten ATAs at a time, where the web page paces
  itself for the public RPC, and fails with no result
  past 500 ATAs.
- All three tools share the 25-second deadline and the per-process scan
  budget above.

For the rent reduction status:

- Each step's feature gate account, owned by the Feature program, holds its
  activation slot once the runtime has activated it. A missing account means
  the step isn't scheduled; an account without a slot means it activates at
  the next epoch boundary. The activation date is that slot's block time, so
  the tool needs no database to say when a step went live.
- The current rent is the RPC's live rent-exempt minimum for 165 bytes. The
  reclaim tool also reads live minimums, so its excess figures rise on their
  own once a step activates.
- The status is the same for every caller, so each instance caches it for a
  minute and shares one RPC read between concurrent calls, outside the scan
  budget. Activation block times are cached for the life of the process.
- The server can't notify anyone. The suggestion to check again is for the
  client (a ChatGPT or Claude scheduled task, for example) to act on.

The HTTP endpoint is intentionally unauthenticated. The limits above are a
small test deployment budget, not per-user quotas.

## Deploy on Vercel

The server deploys to Vercel as is, with the **Node** application preset.
Vercel finds `src/index.ts`, compiles it and the workspace packages it
imports, and runs the whole server as one Vercel Function with Fluid compute.
Its runtime takes the server from the `listen()` call and routes every request
to it, so `HOST` and `PORT` don't apply there.

Project settings:

- Root Directory: `apps/mcp`, with files outside it included (the default),
  so the workspace packages and the lockfile are there.
- Application Preset: Node. Leave the build, output and install commands at
  their defaults; there is no build script.
- Environment variables: `RPC_ENDPOINT` and `RECLAIM_RENT_FEE_BPS`, as above.

The host check accepts the deployment's own domains from Vercel's system
variables (`VERCEL_URL`, `VERCEL_BRANCH_URL`, `VERCEL_PROJECT_PRODUCTION_URL`),
which Vercel exposes by default. Set `PUBLIC_ORIGIN` only for a further custom
domain that isn't the production one. The MCP URL is `https://<domain>/mcp`.

The scan limits are per instance there, and Fluid compute can run several,
so put a shared limit (for example a Vercel Firewall rate limit on `/mcp`) in
front of it for real traffic. Deployment Protection on preview deployments
also blocks MCP clients that can't send its bypass token.

### Analytics

Each tool call that reaches its scan sends one Vercel Web Analytics custom
event, `mcp_tool_call`, with two properties (the plan's limit): `tool` and
`outcome` (`ok`, `limit`, `capacity`, `timeout` or `error`). The address is
never sent. Calls rejected for a malformed address aren't counted.

Events are sent from the production deployment only, and need Web Analytics
enabled on the Vercel project. The event goes to the deployment's own
`VERCEL_URL`; if that URL is behind Deployment Protection, set
`VERCEL_WEB_ANALYTICS_ENDPOINT` to the production domain. Visitor counts mean
little here: the requests come from the AI client's servers, not from users.

The links in the tool results carry `?utm_source=mcp`. The website
(`apps/tools`, `src/lib/analytics.ts`) reads it and sends `referred_visit`
when someone arrives through such a link, and `referred_tx_sent` for each
transaction they then send in that tab, both with the tool and `ref: "mcp"`.
Together with `mcp_tool_call` that gives calls, visits and transactions.

## Sources

- [OpenAI MCP quickstart](https://developers.openai.com/plugins/build/app-quickstart)
- [Connect and test](https://developers.openai.com/plugins/deploy/connect-chatgpt)
- [Plugin guidelines](https://developers.openai.com/plugins/plugin-guidelines)

Documentation checked on 2026-10-08. ChatGPT account and workspace settings
can affect access to custom MCP servers.
