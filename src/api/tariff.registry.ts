import { Injectable, NotFoundException } from '@nestjs/common';
import { Tariff, tariffFromJson } from '../core';
import boka from '../../seed/tariff_boka.json';

/**
 * Временное хранилище тарифов из файлов seed/.
 * После подключения базы тарифы читаются из таблицы tariffs.
 */
@Injectable()
export class TariffRegistry {
  private readonly byCode = new Map<string, Tariff>([['boka', tariffFromJson(boka)]]);

  get(code: string): Tariff {
    const t = this.byCode.get(code);
    if (!t) throw new NotFoundException(`тариф «${code}» не найден`);
    return t;
  }

  codes(): string[] {
    return [...this.byCode.keys()];
  }
}
