import { Args, Info, Mutation, Query, Resolver } from '@nestjs/graphql';
import {
  getDirectiveValues,
  GraphQLIncludeDirective,
  GraphQLSkipDirective,
  Kind,
} from 'graphql';
import type { FieldNode, GraphQLResolveInfo, SelectionSetNode } from 'graphql';
import { WalletService } from './wallet.service.js';
import {
  AccountOperationInput,
  TransferInput,
  WalletOperation,
  WalletUser,
} from './wallet.types.js';

function selectedFields(
  info: GraphQLResolveInfo,
  parents: readonly FieldNode[],
): FieldNode[] {
  const fields: FieldNode[] = [];
  const visitedFragments = new Set<string>();

  function visit(set: SelectionSetNode | undefined) {
    for (const node of set?.selections ?? []) {
      if (
        getDirectiveValues(GraphQLSkipDirective, node, info.variableValues)
          ?.if === true ||
        getDirectiveValues(GraphQLIncludeDirective, node, info.variableValues)
          ?.if === false
      )
        continue;

      if (node.kind === Kind.FIELD) {
        fields.push(node);
      } else if (node.kind === Kind.INLINE_FRAGMENT) {
        visit(node.selectionSet);
      } else if (!visitedFragments.has(node.name.value)) {
        visitedFragments.add(node.name.value);
        visit(info.fragments[node.name.value]?.selectionSet);
      }
    }
  }

  for (const parent of parents) visit(parent.selectionSet);
  return fields;
}

@Resolver()
export class WalletResolver {
  constructor(private readonly wallet: WalletService) {}

  @Query(() => WalletUser, { nullable: true })
  user(@Args('name') name: string, @Info() info: GraphQLResolveInfo) {
    const fields = selectedFields(info, info.fieldNodes);
    const accounts = fields.filter((field) => field.name.value === 'accounts');
    return this.wallet.getUser(name, {
      accounts: accounts.length > 0,
      transactions: selectedFields(info, accounts).some(
        (field) => field.name.value === 'transactions',
      ),
      monthlyStats: fields.some((field) => field.name.value === 'monthlyStats'),
    });
  }

  @Mutation(() => WalletOperation)
  deposit(@Args('input') { accountId, ...input }: AccountOperationInput) {
    return this.wallet.post({
      ...input,
      fromAccountId: null,
      toAccountId: accountId,
    });
  }

  @Mutation(() => WalletOperation)
  withdraw(@Args('input') { accountId, ...input }: AccountOperationInput) {
    return this.wallet.post({
      ...input,
      fromAccountId: accountId,
      toAccountId: null,
    });
  }

  @Mutation(() => WalletOperation)
  transfer(@Args('input') input: TransferInput) {
    return this.wallet.post(input);
  }
}
