import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

const first = process.env.WALLET_TEST_URL ?? 'http://127.0.0.1:3000/graphql';
const second = process.env.WALLET_TEST_PEER ?? first;
const proxy = process.env.WALLET_TEST_PROXY ?? first;

async function graphql(url, query, variables = {}) {
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(process.env.WALLET_API_TOKEN
        ? { authorization: 'Bearer ' + process.env.WALLET_API_TOKEN }
        : {}),
    },
    body: JSON.stringify({ query, variables }),
  });
  assert.equal(response.status, 200, await response.clone().text());
  return response.json();
}

function data(result) {
  assert.equal(result.errors, undefined, JSON.stringify(result.errors));
  return result.data;
}

function code(result, expected) {
  assert.equal(result.errors?.[0]?.extensions?.code, expected, JSON.stringify(result));
}

async function user(url, name) {
  const result = await graphql(url, `
    query Wallet($name: String!) {
      user(name: $name) {
        name
        accounts {
          id currency balance available
          ...History
        }
        monthlyStats { month currency income expense count }
      }
    }
    fragment History on WalletAccount {
      history: transactions { id amount status createdAt }
    }
  `, { name });
  return data(result).user;
}

function account(wallet, id) {
  const found = wallet.accounts.find((item) => item.id === id);
  assert.ok(found, 'Expected account ' + id);
  return found;
}

async function mutation(url, action, input) {
  const inputType = action === 'transfer' ? 'TransferInput' : 'AccountOperationInput';
  return graphql(url, `
    mutation Write($input: ${inputType}!) {
      ${action}(input: $input) { id amount fromAccountId toAccountId createdAt }
    }
  `, { input });
}

test('reads seed balances, holds, signed history and UTC currency totals', async () => {
  const [alice, bob, charlie] = await Promise.all([
    user(proxy, 'Alice'), user(first, 'Bob'), user(second, 'Charlie'),
  ]);
  assert.equal(account(alice, 101).balance, '5723.68');
  assert.equal(account(alice, 101).available, '5423.68');
  assert.equal(account(alice, 102).available, '301.23');
  assert.equal(account(bob, 203).available, '116.67');
  assert.equal(account(charlie, 301).balance, '1047.23');
  assert.equal(account(charlie, 302).available, '0.00');

  const payment = account(alice, 101).history.find(({ id }) => id === 11);
  assert.equal(payment.amount, '-12.34');
  assert.equal(payment.createdAt, '2026-02-01T04:30:00.000Z');
  assert.equal(account(alice, 101).history.find(({ id }) => id === 17).status, 'FAILED');
  assert.deepEqual(alice.monthlyStats.filter(({ month }) => month === '2026-02'), [
    { month: '2026-02', currency: 'EUR', income: '1012.00', expense: '59.97', count: 4 },
    { month: '2026-02', currency: 'USD', income: '226.77', expense: '1212.33', count: 10 },
  ]);
  const names = data(await graphql(proxy, `{
    exact: user(name: "alice") { name }
    missing: user(name: "ALICE") { name }
  }`));
  assert.deepEqual(names, { exact: { name: 'alice' }, missing: null });
  const withoutHistory = data(await graphql(proxy, `
    query($show: Boolean!) {
      user(name: "Alice") { accounts { balance transactions @include(if: $show) { id } } }
    }
  `, { show: false }));
  assert.deepEqual(withoutHistory.user.accounts[0], { balance: '5723.68' });
});

test('posts once across replicas and serializes competing withdrawals and transfers', async () => {
  const key = randomUUID();
  const deposit = (url, amount) => mutation(url, 'deposit', { accountId: 104, amount, idempotencyKey: key });
  const [left, right] = await Promise.all([deposit(first, '100'), deposit(second, '100.00')]);
  const posted = data(left).deposit;
  assert.deepEqual(posted, data(right).deposit);
  assert.ok(posted.id > 70);
  assert.equal(posted.amount, '100.00');
  assert.ok(Math.abs(Date.now() - Date.parse(posted.createdAt)) < 30_000);
  code(await deposit(second, '101'), 'IDEMPOTENCY_CONFLICT');
  for (const amount of ['0', '-1.00', '1.001', '1e2', 'NaN']) {
    code(await deposit(first, amount), 'BAD_USER_INPUT');
  }

  const withdrawals = await Promise.all([first, second].map((url) => mutation(url, 'withdraw', {
    accountId: 104, amount: '80.00', idempotencyKey: randomUUID(),
  })));
  assert.equal(withdrawals.filter((result) => result.data?.withdraw).length, 1);
  code(withdrawals.find((result) => result.errors), 'INSUFFICIENT_FUNDS');
  assert.equal(account(await user(second, 'Alice'), 104).available, '20.00');

  const transfer = (url, fromAccountId, toAccountId, amount) => mutation(url, 'transfer', {
    fromAccountId, toAccountId, amount, idempotencyKey: randomUUID(),
  });
  code(await transfer(first, 104, 104, '1.00'), 'BAD_USER_INPUT');
  code(await transfer(first, 104, 301, '1.00'), 'CURRENCY_MISMATCH');
  code(await transfer(first, 104, 99999, '1.00'), 'NOT_FOUND');
  assert.equal(account(await user(second, 'Alice'), 104).available, '20.00');

  const { transfer: postedTransfer } = data(await transfer(second, 104, 302, '15.00'));
  const opposite = await Promise.all([
    transfer(first, 104, 302, '2.00'), transfer(second, 302, 104, '2.00'),
  ]);
  opposite.forEach(data);
  const from = account(await user(first, 'Alice'), 104);
  const to = account(await user(second, 'Charlie'), 302);
  assert.equal(from.available, '5.00');
  assert.equal(to.available, '15.00');
  assert.equal(from.history.find(({ id }) => id === postedTransfer.id).amount, '-15.00');
  assert.equal(to.history.find(({ id }) => id === postedTransfer.id).amount, '15.00');
});
