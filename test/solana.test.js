import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMint, walletHoldings, looksLikeAddress, TOKEN_2022_PROGRAM, TOKEN_PROGRAM } from '../public/lib/solana.js';
import { onchainUrl } from '../public/lib/data.js';

test('parses a classic SPL mint', () => {
  const m = parseMint({ owner: TOKEN_PROGRAM, data: { program: 'spl-token', parsed: { type: 'mint', info: { mintAuthority: null, freezeAuthority: 'Frz', decimals: 6, supply: '1000' } } } });
  assert.deepEqual([m.program, m.mintAuthority, m.freezeAuthority], ['token', null, 'Frz']);
});

test('parses Token-2022 extensions in RPC jsonParsed shape', () => {
  const m = parseMint({ owner: TOKEN_2022_PROGRAM, data: { program: 'spl-token-2022', parsed: { type: 'mint', info: {
    mintAuthority: null, freezeAuthority: null, decimals: 9, supply: '5', extensions: [
      { extension: 'transferFeeConfig', state: { newerTransferFee: { epoch: 1, maximumFee: 1, transferFeeBasisPoints: 250 }, olderTransferFee: { transferFeeBasisPoints: 0 } } },
      { extension: 'permanentDelegate', state: { delegate: 'Del' } },
      { extension: 'transferHook', state: { authority: 'A', programId: null } },
      { extension: 'defaultAccountState', state: { accountState: 'frozen' } },
      { extension: 'tokenMetadata', state: {} },
    ] } } } });
  assert.equal(m.program, 'token-2022');
  assert.equal(m.extensions.transferFeeBps, 250);
  assert.equal(m.extensions.permanentDelegate, true);
  assert.equal(m.extensions.transferHook, false); // no hook program set
  assert.equal(m.extensions.defaultFrozen, true);
});

test('non-mint accounts return null', () => {
  assert.equal(parseMint(null), null);
  assert.equal(parseMint({ owner: '11111111111111111111111111111111', data: ['', 'base64'] }), null);
  assert.equal(parseMint({ data: { parsed: { type: 'account', info: {} } } }), null);
});

test('wallet holdings merge accounts and skip empty ones', () => {
  const acc = (mint, ui) => ({ account: { data: { parsed: { info: { mint, tokenAmount: { uiAmountString: ui } } } } } });
  const h = walletHoldings({ value: [acc('A', '1.5'), acc('B', '0'), acc('A', '2')] }, { value: [acc('C', '10')] });
  assert.deepEqual(h, [{ mint: 'A', amount: 3.5 }, { mint: 'C', amount: 10 }]);
});

test('address check and URL building', () => {
  assert.ok(looksLikeAddress('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'));
  assert.ok(!looksLikeAddress('0xdac17f958d2ee523a2206206994597c13d831ec7'));
  assert.ok(!looksLikeAddress('hello'));
  assert.equal(onchainUrl('direct', 'networks/solana/tokens/X/info'), 'https://api.geckoterminal.com/api/v2/networks/solana/tokens/X/info');
  assert.equal(onchainUrl('server', '/networks/solana/tokens/X/info'), 'api/cg/onchain/networks/solana/tokens/X/info');
});
