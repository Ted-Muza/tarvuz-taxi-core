import { Module } from '@nestjs/common';
import { HealthController } from './api/health.controller';
import { EstimateController } from './api/estimate.controller';
import { TariffRegistry } from './api/tariff.registry';

@Module({
  controllers: [HealthController, EstimateController],
  providers: [TariffRegistry],
})
export class AppModule {}
