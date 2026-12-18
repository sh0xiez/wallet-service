import {
  Field,
  GraphQLISODateTime,
  InputType,
  Int,
  ObjectType,
  registerEnumType,
} from '@nestjs/graphql';
import { TransactionStatus } from '../generated/prisma/enums.js';

registerEnumType(TransactionStatus, { name: 'TransactionStatus' });

@ObjectType()
export class AccountPosting {
  @Field(() => Int)
  id!: number;

  @Field()
  amount!: string;

  @Field(() => TransactionStatus)
  status!: TransactionStatus;

  @Field(() => GraphQLISODateTime)
  createdAt!: Date;
}

@ObjectType()
export class WalletAccount {
  @Field(() => Int)
  id!: number;

  @Field()
  currency!: string;

  @Field()
  balance!: string;

  @Field()
  available!: string;

  @Field(() => [AccountPosting])
  transactions!: AccountPosting[];
}

@ObjectType()
export class MonthlyStats {
  @Field()
  month!: string;

  @Field()
  currency!: string;

  @Field()
  income!: string;

  @Field()
  expense!: string;

  @Field(() => Int)
  count!: number;
}

@ObjectType({ description: 'A wallet owner and their accounts.' })
export class WalletUser {
  @Field()
  name!: string;

  @Field(() => [WalletAccount])
  accounts!: WalletAccount[];

  @Field(() => [MonthlyStats])
  monthlyStats!: MonthlyStats[];
}

@InputType()
class MoneyOperationInput {
  @Field()
  amount!: string;

  @Field()
  idempotencyKey!: string;
}

@InputType()
export class AccountOperationInput extends MoneyOperationInput {
  @Field(() => Int)
  accountId!: number;
}

@InputType()
export class TransferInput extends MoneyOperationInput {
  @Field(() => Int)
  fromAccountId!: number;

  @Field(() => Int)
  toAccountId!: number;
}

@ObjectType()
export class WalletOperation {
  @Field(() => Int)
  id!: number;

  @Field()
  amount!: string;

  @Field(() => Int, { nullable: true })
  fromAccountId!: number | null;

  @Field(() => Int, { nullable: true })
  toAccountId!: number | null;

  @Field(() => GraphQLISODateTime)
  createdAt!: Date;
}
