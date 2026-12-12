// Small Solana helpers: no SDK, just JSON-RPC with jsonParsed encoding.

export const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const TOKEN_2022_PROGRAM = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';

const B58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export const looksLikeAddress = (s) => typeof s === 'string' && B58.test(s.trim());

// Turn a jsonParsed account (from getAccountInfo / getMultipleAccounts) into mint facts.
// Returns null if the account is not a token mint.
export function parseMint(account) {
  if (!account || !account.data || typeof account.data !== 'object') return null;
  const parsed = account.data.parsed;
  if (!parsed || parsed.type !== 'mint') return null;
  const info = parsed.info || {};
  const program = account.owner === TOKEN_2022_PROGRAM || account.data.program === 'spl-token-2022' ? 'token-2022' : 'token';
  const ext = { transferFeeBps: null, permanentDelegate: false, transferHook: false, nonTransferable: false, defaultFrozen: false, pausable: false };
  for (const e of info.extensions || []) {
    const s = e.state || {};
    switch (e.extension) {
      case 'transferFeeConfig': {
        const fee = s.newerTransferFee || s.olderTransferFee || {};
        const bps = Number(fee.transferFeeBasisPoints);
        ext.transferFeeBps = Number.isFinite(bps) ? bps : null;
        break;
      }
      case 'permanentDelegate': ext.permanentDelegate = !!s.delegate; break;
      case 'transferHook': ext.transferHook = !!s.programId; break;
      case 'nonTransferable': ext.nonTransferable = true; break;
      case 'defaultAccountState': ext.defaultFrozen = String(s.accountState).toLowerCase() === 'frozen'; break;
      case 'pausableConfig': ext.pausable = !!s.authority; break;
      default: break;
    }
  }
  return {
    program,
    mintAuthority: info.mintAuthority || null,
    freezeAuthority: info.freezeAuthority || null,
    decimals: info.decimals,
    supply: info.supply,
    extensions: ext,
  };
}

// From getTokenAccountsByOwner (jsonParsed) results, list { mint, amount } with a non-zero balance.
export function walletHoldings(...results) {
  const byMint = new Map();
  for (const r of results) {
    for (const acc of r?.value || []) {
      const info = acc?.account?.data?.parsed?.info;
      if (!info?.mint) continue;
      const amt = Number(info.tokenAmount?.uiAmountString ?? info.tokenAmount?.uiAmount ?? 0);
      if (!(amt > 0)) continue;
      byMint.set(info.mint, (byMint.get(info.mint) || 0) + amt);
    }
  }
  return [...byMint].map(([mint, amount]) => ({ mint, amount }));
}

export function rpcBody(method, params, id = 1) {
  return { jsonrpc: '2.0', id, method, params };
}
