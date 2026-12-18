import { ApolloServerPluginLandingPageDisabled } from '@apollo/server/plugin/disabled';
import { ApolloDriver, ApolloDriverConfig } from '@nestjs/apollo';
import { Module } from '@nestjs/common';
import { GraphQLModule } from '@nestjs/graphql';
import { AppResolver } from './app.resolver.js';
import { HealthController } from './health.controller.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { WalletModule } from './wallet/wallet.module.js';

@Module({
  imports: [
    GraphQLModule.forRoot<ApolloDriverConfig>({
      driver: ApolloDriver,
      autoSchemaFile: true,
      playground: false,
      introspection: process.env.GRAPHQL_INTROSPECTION !== 'false',
      includeStacktraceInErrorResponses: false,
      plugins: [ApolloServerPluginLandingPageDisabled()],
      formatError: (error) =>
        error.extensions?.code === 'INTERNAL_SERVER_ERROR'
          ? {
              message: 'Internal server error.',
              extensions: { code: 'INTERNAL_SERVER_ERROR' },
            }
          : error,
    }),
    PrismaModule,
    WalletModule,
  ],
  controllers: [HealthController],
  providers: [AppResolver],
})
export class AppModule {}
