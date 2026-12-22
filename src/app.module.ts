import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ApiKeyGuard } from './api/api-key.guard';
import { EstimateController } from './api/estimate.controller';
import { HealthController } from './api/health.controller';
import { TariffRegistry } from './api/tariff.registry';
import { TaxiController } from './api/taxi.controller';
import { DbService } from './db/db.service';
import { ClientsService } from './taxi/clients.service';
import { DriversService } from './taxi/drivers.service';
import { OrdersService } from './taxi/orders.service';

@Module({
  controllers: [HealthController, EstimateController, TaxiController],
  providers: [TariffRegistry, DbService, OrdersService, DriversService, ClientsService, { provide: APP_GUARD, useClass: ApiKeyGuard }],
})
export class AppModule {}
