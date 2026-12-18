import { Module } from '@nestjs/common';
import { WalletResolver } from './wallet.resolver.js';
import { WalletService } from './wallet.service.js';

@Module({ providers: [WalletResolver, WalletService] })
export class WalletModule {}
