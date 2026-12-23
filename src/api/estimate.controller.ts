import { BadRequestException, Body, Controller, Get, Post } from '@nestjs/common';
import { Roles } from '../auth/auth.guard';
import { activeTimeSurcharges, calculate, Fix, measure, Surcharge, TripMeter } from '../core';
import { TariffRegistry } from './tariff.registry';

interface EstimateBody {
  tariff: string;
  trip: TripMeter;
  surcharges?: Surcharge[];
  /** когда создан заказ (ISO); по умолчанию сейчас. От него зависит ночная надбавка. */
  at?: string;
}

interface MeterBody {
  tariff: string;
  fixes: Fix[];
  waitMin?: number;
  stopMin?: number;
  surcharges?: Surcharge[];
  at?: string;
}

const when = (at?: string): Date => {
  if (!at) return new Date();
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) throw new BadRequestException('поле at должно быть датой в формате ISO');
  return d;
};

const num = (v: unknown, name: string): number => {
  if (v == null) return 0;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
    throw new BadRequestException(`поле ${name} должно быть неотрицательным числом`);
  }
  return v;
};

@Roles('operator', 'partner', 'driver', 'system')
@Controller()
export class EstimateController {
  constructor(private readonly tariffs: TariffRegistry) {}

  @Get('tariffs')
  list() {
    return this.tariffs.codes();
  }

  /** Стоимость по готовым показаниям таксометра. */
  @Post('estimate')
  estimate(@Body() body: EstimateBody) {
    if (!body?.tariff || !body.trip) throw new BadRequestException('нужны поля tariff и trip');
    const trip: TripMeter = {
      cityKm: num(body.trip.cityKm, 'trip.cityKm'),
      countryKm: num(body.trip.countryKm, 'trip.countryKm'),
      waitMin: num(body.trip.waitMin, 'trip.waitMin'),
      stopMin: num(body.trip.stopMin, 'trip.stopMin'),
      idleMin: num(body.trip.idleMin, 'trip.idleMin'),
    };
    const tariff = this.tariffs.get(body.tariff);
    return calculate(tariff, trip, [...activeTimeSurcharges(tariff, when(body.at)), ...(body.surcharges ?? [])]);
  }

  /** Пересчёт записанного трека: километры, простой и сумма. */
  @Post('meter')
  meter(@Body() body: MeterBody) {
    if (!body?.tariff || !Array.isArray(body.fixes)) throw new BadRequestException('нужны поля tariff и fixes');
    if (body.fixes.length > 20000) throw new BadRequestException('слишком длинный трек');
    const tariff = this.tariffs.get(body.tariff);
    const meter = measure(body.fixes, { idleSpeedKmh: tariff.idleSpeedKmh ?? 5 });
    const receipt = calculate(
      tariff,
      {
        cityKm: meter.cityKm,
        countryKm: meter.countryKm,
        idleMin: meter.idleS / 60,
        waitMin: num(body.waitMin, 'waitMin'),
        stopMin: num(body.stopMin, 'stopMin'),
      },
      [...activeTimeSurcharges(tariff, when(body.at)), ...(body.surcharges ?? [])],
    );
    return { meter, receipt };
  }
}
