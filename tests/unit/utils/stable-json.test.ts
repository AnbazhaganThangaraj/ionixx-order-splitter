import { fingerprintBody, sha256Hex, stableStringify } from '../../../src/utils/crypto';

describe('stableStringify', () => {
  it('serialises objects with sorted keys, recursively', () => {
    expect(stableStringify({ b: 1, a: { d: [3, { y: 1, x: 2 }], c: null } })).toBe(
      '{"a":{"c":null,"d":[3,{"x":2,"y":1}]},"b":1}',
    );
  });

  it('gives the same fingerprint regardless of key order', () => {
    const one = sha256Hex(stableStringify({ orderType: 'BUY', totalAmount: '100' }));
    const two = sha256Hex(stableStringify({ totalAmount: '100', orderType: 'BUY' }));
    expect(one).toBe(two);
  });

  it('keeps array order (it is meaningful) and handles primitives', () => {
    expect(stableStringify([2, 1])).not.toBe(stableStringify([1, 2]));
    expect(stableStringify(undefined)).toBe('null');
    expect(stableStringify('x')).toBe('"x"');
  });
});

describe('fingerprintBody', () => {
  it('treats numbers and decimal strings with the same value alike', () => {
    const base = fingerprintBody({ totalAmount: '100', portfolio: [{ allocation: '60' }] });
    expect(fingerprintBody({ totalAmount: 100, portfolio: [{ allocation: 60 }] })).toBe(base);
    expect(fingerprintBody({ portfolio: [{ allocation: '60.0' }], totalAmount: '100.00' })).toBe(
      base,
    );
  });

  it('still tells different amounts and different strings apart', () => {
    const base = fingerprintBody({ totalAmount: '100', symbol: 'AAPL' });
    expect(fingerprintBody({ totalAmount: '100.01', symbol: 'AAPL' })).not.toBe(base);
    expect(fingerprintBody({ totalAmount: '100', symbol: 'aapl' })).not.toBe(base);
  });
});
