import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AuthController } from './api/auth.controller';
import { CallsController } from './api/calls.controller';
import { EstimateController } from './api/estimate.controller';
import { GoController } from './api/go.controller';
import { HealthController } from './api/health.controller';
import { TariffRegistry } from './api/tariff.registry';
import { AdminController } from './api/admin.controller';
import { RulesController } from './api/rules.controller';
import { PanelController } from './api/panel.controller';
import { TaxiController } from './api/taxi.controller';
import { AuthGuard } from './auth/auth.guard';
import { AuthService } from './auth/auth.service';
import { GoAuthService } from './auth/go-auth.service';
import { DbService } from './db/db.service';
import { Notifier } from './realtime/notifier';
import { RealtimeGateway } from './realtime/realtime.gateway';
import { AuditService } from './taxi/audit.service';
import { CallsService } from './taxi/calls';
import { ClientsService } from './taxi/clients.service';
import { ReportsService } from './taxi/reports.service';
import { DriversService } from './taxi/drivers.service';
import { OrdersService } from './taxi/orders.service';
import { PushService } from './taxi/push.service';
import { RoutingService } from './taxi/routing.service';

@Module({
  controllers: [HealthController, AuthController, EstimateController, TaxiController, PanelController, AdminController, RulesController, GoController, CallsController],
  providers: [
    TariffRegistry, DbService, Notifier, AuthService, GoAuthService, DriversService, ClientsService, ReportsService, AuditService, RoutingService, RealtimeGateway, CallsService, PushService,
    { provide: OrdersService, useFactory: (db: DbService, n: Notifier) => new OrdersService(db, n), inject: [DbService, Notifier] },
    { provide: APP_GUARD, useClass: AuthGuard },
  ],
})
export class AppModule {}
