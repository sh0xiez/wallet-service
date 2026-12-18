import { Injectable } from '@nestjs/common';
import { GraphQLError } from 'graphql';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type {
  AccountPosting,
  MonthlyStats,
  WalletAccount,
  WalletOperation,
  WalletUser,
} from './wallet.types.js';

interface WalletSelection {
  accounts: boolean;
  transactions: boolean;
  monthlyStats: boolean;
}

interface Operation {
  fromAccountId: number | null;
  toAccountId: number | null;
  amount: string;
  idempotencyKey: string;
}

type AccountBalance = Omit<
  WalletAccount,
  'balance' | 'available' | 'transactions'
> & {
  balance: Prisma.Decimal;
  available: Prisma.Decimal;
};
type MonthlyAggregate = Omit<MonthlyStats, 'income' | 'expense'> & {
  income: Prisma.Decimal;
  expense: Prisma.Decimal;
};
type PostingRow = Omit<AccountPosting, 'amount'> & {
  accountId: number;
  amount: Prisma.Decimal;
};

const completedTotal = Prisma.sql`COALESCE(SUM(p.amount) FILTER (WHERE p.status = 'COMPLETED'), 0)`;
const availableTotal = Prisma.sql`${completedTotal} - COALESCE(SUM(p.reserved), 0)`;

function walletError(code: string, message: string): never {
  throw new GraphQLError(message, { extensions: { code } });
}

@Injectable()
export class WalletService {
  constructor(private readonly prisma: PrismaService) {}

  async getUser(
    name: string,
    selection: WalletSelection,
  ): Promise<WalletUser | null> {
    if (!selection.accounts && !selection.monthlyStats) {
      return this.prisma.user
        .findUnique({ where: { name }, select: { name: true } })
        .then((user) => user && { ...user, accounts: [], monthlyStats: [] });
    }

    return this.prisma.$transaction(
      async (db) => {
        const user = await db.user.findUnique({ where: { name } });
        if (!user) return null;

        const accounts = selection.accounts
          ? await this.getAccounts(db, user.id)
          : [];
        if (selection.transactions) {
          const byId = new Map(
            accounts.map((account) => [account.id, account]),
          );
          const postings = await db.$queryRaw<PostingRow[]>`
          SELECT p.id, p.account_id AS "accountId", p.amount, p.status::text AS status,
                 p.created_at AT TIME ZONE 'UTC' AS "createdAt"
          FROM accounts a JOIN wallet_postings p ON p.account_id = a.id
          WHERE a.user_id = ${user.id}
          ORDER BY p.created_at DESC, p.id DESC
        `;
          for (const { accountId, amount, ...posting } of postings) {
            byId
              .get(accountId)
              ?.transactions.push({ ...posting, amount: amount.toFixed(2) });
          }
        }

        const monthlyStats = selection.monthlyStats
          ? await this.getMonthlyStats(db, user.id)
          : [];
        return { name: user.name, accounts, monthlyStats };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  async post(operation: Operation): Promise<WalletOperation> {
    const { fromAccountId, toAccountId, amount, idempotencyKey } = operation;
    if (
      !/^(?:0|[1-9][0-9]{0,17})(?:\.[0-9]{1,2})?$/.test(amount) ||
      !new Prisma.Decimal(amount).gt(0)
    ) {
      walletError(
        'BAD_USER_INPUT',
        'Amount must be a positive decimal with up to two fractional digits.',
      );
    }
    if (
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(idempotencyKey)
    ) {
      walletError('BAD_USER_INPUT', 'Idempotency key must be a UUID.');
    }
    const ids = [fromAccountId, toAccountId].filter(
      (id): id is number => id !== null,
    );
    if (
      ids.some((id) => !Number.isInteger(id) || id <= 0) ||
      fromAccountId === toAccountId
    ) {
      walletError('BAD_USER_INPUT', 'Provide valid and distinct account IDs.');
    }

    const decimal = new Prisma.Decimal(amount);
    const key = idempotencyKey.toLowerCase();
    return this.prisma.$transaction(
      async (db) => {
        await db.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${key}::text, 319))`;
        const previous = await db.transaction.findUnique({
          where: { idempotencyKey: key },
        });
        if (previous) {
          if (
            previous.accountFromId !== fromAccountId ||
            previous.accountToId !== toAccountId ||
            !previous.amount.equals(decimal)
          ) {
            walletError(
              'IDEMPOTENCY_CONFLICT',
              'The idempotency key belongs to a different operation.',
            );
          }
          return this.operationResult(previous);
        }

        const accounts = await db.$queryRaw<{ id: number; currency: string }[]>`
        SELECT id, currency FROM accounts
        WHERE id IN (${Prisma.join(ids)})
        ORDER BY id
        FOR NO KEY UPDATE
      `;
        if (accounts.length !== ids.length)
          walletError('NOT_FOUND', 'Account not found.');
        if (
          accounts.length === 2 &&
          accounts[0].currency !== accounts[1].currency
        ) {
          walletError(
            'CURRENCY_MISMATCH',
            'Both accounts must use the same currency.',
          );
        }

        if (fromAccountId !== null) {
          const [totals] = await db.$queryRaw<{ available: Prisma.Decimal }[]>`
          SELECT ${availableTotal} AS available
          FROM wallet_postings p WHERE p.account_id = ${fromAccountId}
        `;
          if (totals.available.lt(decimal)) {
            walletError(
              'INSUFFICIENT_FUNDS',
              'The source account has insufficient available funds.',
            );
          }
        }

        const transaction = await db.transaction.create({
          data: {
            accountFromId: fromAccountId,
            accountToId: toAccountId,
            amount: decimal,
            idempotencyKey: key,
            status: 'COMPLETED',
          },
        });
        return this.operationResult(transaction);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
    );
  }

  private async getAccounts(
    db: Prisma.TransactionClient,
    userId: number,
  ): Promise<WalletAccount[]> {
    const rows = await db.$queryRaw<AccountBalance[]>`
      SELECT a.id, a.currency, ${completedTotal} AS balance, ${availableTotal} AS available
      FROM accounts a LEFT JOIN wallet_postings p ON p.account_id = a.id
      WHERE a.user_id = ${userId}
      GROUP BY a.id, a.currency
      ORDER BY a.id
    `;
    return rows.map(({ balance, available, ...account }) => ({
      ...account,
      balance: balance.toFixed(2),
      available: available.toFixed(2),
      transactions: [],
    }));
  }

  private async getMonthlyStats(
    db: Prisma.TransactionClient,
    userId: number,
  ): Promise<MonthlyStats[]> {
    const rows = await db.$queryRaw<MonthlyAggregate[]>`
      SELECT to_char(p.created_at AT TIME ZONE 'UTC', 'YYYY-MM') AS month,
             a.currency,
             COALESCE(SUM(p.amount) FILTER (WHERE p.amount > 0), 0) AS income,
             COALESCE(-SUM(p.amount) FILTER (WHERE p.amount < 0), 0) AS expense,
             COUNT(*)::integer AS count
      FROM accounts a
      JOIN wallet_postings p ON p.account_id = a.id
      LEFT JOIN accounts other ON other.id = p.other_account_id
      WHERE a.user_id = ${userId} AND p.status = 'COMPLETED'
        AND other.user_id IS DISTINCT FROM a.user_id
      GROUP BY 1, 2
      ORDER BY 1, 2
    `;
    return rows.map(({ income, expense, ...row }) => ({
      ...row,
      income: income.toFixed(2),
      expense: expense.toFixed(2),
    }));
  }

  private operationResult(row: {
    id: number;
    amount: Prisma.Decimal;
    accountFromId: number | null;
    accountToId: number | null;
    createdAt: Date;
  }): WalletOperation {
    return {
      id: row.id,
      amount: row.amount.toFixed(2),
      fromAccountId: row.accountFromId,
      toAccountId: row.accountToId,
      createdAt: row.createdAt,
    };
  }
}
