#!/usr/bin/env node
/**
 * Firefox Math.random() Predictor
 *
 * Based on the original research and Python/C implementation by Dennis Yurichev:
 * https://yurichev.com/blog/xorshift/
 *
 * Ported to a single JavaScript file so JS developers can use it directly.
 */
const { init } = require('z3-solver');

// ── Constants ──────────────────────────────────────────────────────
const MASK64 = (1n << 64n) - 1n;
const MASK53 = (1n << 53n) - 1n;
const TWO_NEG_53 = 2 ** -53; // 0x1.0p-53

// ── Helpers ────────────────────────────────────────────────────────

/** Convert a Math.random() float to its 53-bit mantissa */
function getMantissa(f) {
  return BigInt(Math.floor(f / TWO_NEG_53));
}

/** Plain BigInt xorshift128+ (matches Firefox's implementation) */
function xorshift128plus(state) {
  let t = state[0];
  let s = state[1];
  state[0] = s;
  t ^= (t << 23n) & MASK64;
  t ^= t >> 17n;
  t ^= s ^ (s >> 26n);
  state[1] = t;
  return (t + s) & MASK64;
}

/** Convert a raw xorshift128+ output to a Math.random()-style double */
function toDouble(raw) {
  return Number(raw & MASK53) * TWO_NEG_53;
}

/** Safely extract a BigInt from a Z3 model evaluation */
function extractUint64(expr) {
  try {
    if (typeof expr.value === 'function') {
      return BigInt.asUintN(64, expr.value());
    }
  } catch (_) {}
  // Fallback: parse the string / S-expression
  const s = typeof expr.sexpr === 'function' ? expr.sexpr() : String(expr);
  if (s.startsWith('#x')) return BigInt('0x' + s.slice(2));
  if (s.startsWith('#b')) return BigInt('0b' + s.slice(2));
  return BigInt.asUintN(64, BigInt(s));
}

// ── Main ───────────────────────────────────────────────────────────
async function main() {
  const args = process.argv.slice(2);

  if (args.length < 3) {
    console.log('Usage: node predict.js <r1> <r2> <r3> [count]\n');
    console.log('Arguments:');
    console.log('  r1, r2, r3  Three consecutive Math.random() outputs from Firefox');
    console.log('  count       Number of future values to predict (default: 10)\n');
    console.log('Example:');
    console.log('  node predict.js 0.4463975543696004 0.2791662040607401 0.18142128106456157');
    process.exit(1);
  }

  const observed = args.slice(0, 3).map(Number);
  const count = parseInt(args[3]) || 10;

  console.log('=== Firefox Math.random() Predictor ===\n');
  console.log('Observed values:');
  observed.forEach((v, i) => console.log(`  ${i + 1}. ${v}`));
  console.log('');

  // ── Step 1: Recover PRNG state with Z3 ─────────────────────────
  console.log('Step 1: Recovering internal PRNG state (this may take a moment)...');

  const { Context } = await init();
  const { Solver, BitVec } = new Context('main');

  // Symbolic initial state
  const initA = BitVec.const('state_a', 64);
  const initB = BitVec.const('state_b', 64);

  let a = initA;
  let b = initB;

  // Symbolically execute xorshift128+ for each observed output
  const symOutputs = [];
  for (let i = 0; i < 3; i++) {
    let t = a;
    let s = b;
    a = s;
    t = t.xor(t.shl(23));
    t = t.xor(t.lshr(17));
    t = t.xor(s.xor(s.lshr(26)));
    b = t;
    symOutputs.push(t.add(s));
  }

  // Constrain symbolic outputs to match observed mantissas
  const solver = new Solver();
  const mask53 = BitVec.val(MASK53, 64);
  const mantissas = observed.map(getMantissa);

  for (let i = 0; i < 3; i++) {
    const expected = BitVec.val(mantissas[i], 64);
    const one = BitVec.val(1n, 64);
    // Allow ±1 rounding tolerance (same as the Python solver)
    solver.add(symOutputs[i].and(mask53).ugt(expected.sub(one)));
    solver.add(symOutputs[i].and(mask53).ult(expected.add(one)));
  }

  const status = await solver.check();
  if (status !== 'sat') {
    console.error('\nFailed to recover state.');
    console.error('Make sure you provided 3 consecutive Math.random() outputs from Firefox.');
    process.exit(1);
  }

  const model = solver.model();
  const recoveredA = extractUint64(model.eval(initA));
  const recoveredB = extractUint64(model.eval(initB));

  console.log(`  state_a = ${recoveredA}`);
  console.log(`  state_b = ${recoveredB}\n`);

  // ── Step 2: Predict future values ──────────────────────────────
  const state = [recoveredA, recoveredB];

  // Advance past the 3 observed values
  for (let i = 0; i < 3; i++) {
    xorshift128plus(state);
  }

  console.log(`Step 2: Next ${count} predicted Math.random() values:\n`);
  for (let i = 0; i < count; i++) {
    const raw = xorshift128plus(state);
    console.log(`  ${String(i + 1).padStart(3)}. ${toDouble(raw)}`);
  }
}

main().catch(err => {
  console.error('Error:', err.message || err);
  process.exit(1);
});
