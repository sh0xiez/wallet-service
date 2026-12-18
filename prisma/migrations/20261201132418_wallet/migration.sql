BEGIN;

ALTER TABLE "transactions"
  ALTER COLUMN "amount" TYPE NUMERIC(20, 2) USING round("amount"::numeric, 2),
  ALTER COLUMN "created_at" SET DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN "idempotency_key" UUID,
  ADD CONSTRAINT "transactions_amount_positive"
    CHECK ("amount" > 0 AND "amount" <> 'NaN'::numeric),
  ADD CONSTRAINT "transactions_account_endpoints"
    CHECK (("account_from" IS NOT NULL OR "account_to" IS NOT NULL)
      AND ("account_from" IS NULL OR "account_to" IS NULL OR "account_from" <> "account_to"));

ALTER TABLE "transactions"
  DROP CONSTRAINT "transactions_account_from_fkey",
  DROP CONSTRAINT "transactions_account_to_fkey",
  DROP CONSTRAINT "transactions_parent_id_fkey",
  ADD CONSTRAINT "transactions_account_from_fkey" FOREIGN KEY ("account_from")
    REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "transactions_account_to_fkey" FOREIGN KEY ("account_to")
    REFERENCES "accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "transactions_parent_id_fkey" FOREIGN KEY ("parent_id")
    REFERENCES "transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE UNIQUE INDEX "users_name_key" ON "users"("name");
CREATE UNIQUE INDEX "transactions_idempotency_key_key" ON "transactions"("idempotency_key");
CREATE INDEX "accounts_user_id_idx" ON "accounts"("user_id");
CREATE INDEX "transactions_account_from_created_at_id_idx" ON "transactions"("account_from", "created_at", "id");
CREATE INDEX "transactions_account_to_created_at_id_idx" ON "transactions"("account_to", "created_at", "id");
CREATE INDEX "transactions_parent_id_status_idx" ON "transactions"("parent_id", "status");

SELECT setval('users_id_seq', GREATEST((SELECT max(id) FROM users), (SELECT last_value FROM users_id_seq)));
SELECT setval('accounts_id_seq', GREATEST((SELECT max(id) FROM accounts), (SELECT last_value FROM accounts_id_seq)));
SELECT setval('transactions_id_seq', GREATEST((SELECT max(id) FROM transactions), (SELECT last_value FROM transactions_id_seq)));

-- One signed posting per affected account. A debit hold reserves funds until
-- a completed or failed child with the same endpoints closes the authorization.
CREATE VIEW wallet_postings AS
SELECT t.id, t.account_from AS account_id, t.account_to AS other_account_id,
       -t.amount AS amount, t.status, t.created_at,
       CASE WHEN t.status = 'HELD' AND NOT EXISTS (
         SELECT 1 FROM transactions child
         WHERE child.parent_id = t.id AND child.status IN ('COMPLETED', 'FAILED')
           AND child.account_from = t.account_from
           AND child.account_to IS NOT DISTINCT FROM t.account_to
       ) THEN t.amount ELSE 0 END AS reserved
FROM transactions t
WHERE t.account_from IS NOT NULL
UNION ALL
SELECT t.id, t.account_to, t.account_from,
       t.amount, t.status, t.created_at, 0::numeric
FROM transactions t
WHERE t.account_to IS NOT NULL;

COMMIT;
