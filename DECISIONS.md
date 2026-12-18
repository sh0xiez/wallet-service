# Design decisions

## Money and currency

Amounts use PostgreSQL `NUMERIC(20,2)`. Prisma reads them as decimals and GraphQL returns decimal strings such as `"2500.10"`. With GraphQL Float, the example response would contain `2500.1` as a JSON number. Some values, such as `0.1`, have no exact binary floating-point representation. Inputs allow positive amounts with up to two fractional digits and reject exponent notation and silent rounding. Transfers require matching currencies. The paired FX entries in the seed are independent same-currency postings via the FX desk.

## Primary keys and seed data

The existing serial IDs are part of the fixture. Explicit IDs bypass PostgreSQL sequences, so the next automatic transaction ID would otherwise start at 1 and collide. The follow-up migration advances all three sequences, preserving any higher value. The first new transaction on a fresh database is 71. The two original migrations remain intact.

## Balance and available

The ledger view exposes a debit and a credit for each internal transfer. A deposit has only a credit and a withdrawal only a debit. Balance sums completed signed postings. Available subtracts open outgoing holds. Pending incoming funds and failed operations have no effect on either amount.

A completed or failed child with the same endpoints closes its authorization. Alice's account 101 has an 80.00 hold followed by a final 64.50 capture. The capture debits 64.50 and releases the unused 15.50. A 25.00 hold with a failed child releases in full. The remaining 300.00 hold gives a balance of 5723.68 and available funds of 5423.68. History retains all statuses for audit.

## Monthly statistics

Bookings use the UTC month of the completed posting. A row represents one month and one currency. There is no FX rate in the data, so summing currencies would produce a misleading total. Internal transfers between accounts of one user are excluded from monthly activity, but remain in the account ledgers. Refunds and chargebacks are booked in their own month in the actual direction of movement. Income and expense are both positive magnitudes. Count is the number of included bookings. Empty months produce no rows.

## Mutations and concurrency

Each write uses one PostgreSQL transaction. It first takes an advisory transaction lock scoped to the request UUID, then locks the affected accounts in ascending ID order using `FOR NO KEY UPDATE`. Under Read Committed, the balance query after the account lock sees commits by the preceding writer. The second withdrawal cannot pass on a stale balance. A consistent account order also applies to transfers in opposite directions. A transfer writes one ledger row for both sides.

A unique UUID constraint is the persistent idempotency guarantee. Replaying the same normalized payload returns the original receipt, even on another replica. Reusing the key for different input returns a conflict. Failures roll back without consuming the key. No correctness assumption depends on nginx routing or process memory. Any future path that writes holds or postings must follow the same lock order.

## GraphQL reads

GraphQL selections determine which sets are read, including when a field is requested through fragments or an alias. A user query that selects balances and monthly totals takes three SQL reads. The first finds the user by exact name, the second calculates all account balances, and the third groups monthly activity. Selecting history adds one SQL read for the user’s postings. The account count does not change the number of reads. A Repeatable Read transaction keeps balances, history and statistics on one snapshot. PostgreSQL calculates the balances and totals from indexed account postings. Full histories and whole-ledger aggregates are appropriate for this fixture. Before exposing large histories, add cursor pagination and benchmark queries on production-sized data.

## Database initialization

Compose waits for PostgreSQL, runs `prisma migrate deploy` in one migration service, then starts the two app replicas after that service exits successfully. The app entrypoint only starts NestJS. Migration history records completed migrations and Prisma's migration lock protects concurrent deploy commands. In Kubernetes the equivalent is a release-scoped migration Job followed by rollout.

## Docker and access

The final app image runs as a non-root user and contains compiled JavaScript, the generated Prisma client and runtime dependencies. Prisma CLI, TypeScript and migration files remain in the separate migration target. The app and nginx use no bind mounts for application code. nginx publishes a loopback port and resolves both replicas through Docker DNS. PostgreSQL uses a persistent volume. In the Compose integration check, both app replicas passed the readiness probe about six seconds after their containers started. This measures the time until the first successful probe. The run did not record the image size. Compose defaults are for the fixture. Deploy behind a trusted authenticated gateway, set a service token and database credentials, and use role-scoped database access before connecting real customer data. The API accepts trusted ledger instructions and contains no payment processor or end-user identity system.

## Template conventions

This implementation retains NestJS, Prisma, GraphQL, PostgreSQL, migration-based fixtures, port 3917 for Nest and probes every 17 seconds. A modular Nest application keeps deployment and the PostgreSQL transaction boundary straightforward. The template proposed process-local locks and a cache. Two replicas have separate memory, and one account can be updated by requests from different clients. PostgreSQL coordinates writes and remains the source for balances. The client is generated from the locked dependencies at build time. Tests live in `tests/` and use Node's test runner against HTTP and a real database.

## Verification

The Compose integration workflow checks that both containers are healthy and exercises seeded balances, hold settlement, simultaneous withdrawals through separate replicas, atomic transfers and repeated requests. Clean and repeat migrations were also checked against PostgreSQL 17.
