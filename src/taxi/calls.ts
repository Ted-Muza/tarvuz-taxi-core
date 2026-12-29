import { Injectable } from '@nestjs/common';
import { normPhone } from './orders.service';

export type CallState = 'ringing' | 'answered' | 'ended';
/** Что нужно звонящему: такси, доставка или услуга исполнителя (мастер, грузовые, трезвый водитель, Дед Мороз). */
export const CALL_KINDS = ['taxi', 'delivery', 'service'] as const;
export type CallKind = (typeof CALL_KINDS)[number];
export interface Call {
  /** номер звонка у АТС; если она его не даёт, звонки различаются по телефону */
  id: string;
  serviceId: number;
  /** null: номер скрыт или не разобран */
  phone: string | null;
  state: CallState;
  /** на какую линию или какому оператору звонят (как сообщила АТС) */
  line: string | null;
  at: number;
  /** когда АТС сообщала о нём последний раз */
  heard: number;
  /** оператор уже открыл по этому звонку такси, доставку или услугу: у остальных карточка убирается */
  takenBy: number | null;
  takenAs: CallKind | null;
}

/** Столько живёт звонок, о конце которого АТС не сообщила. */
const FORGET_MS = 15 * 60_000;
/** Законченный звонок ещё виден: клиент мог бросить трубку, а оператор ему перезвонит. */
const ENDED_MS = 60_000;
const MAX = 200;

/**
 * Звонки, которые идут прямо сейчас. Хранятся в памяти: они живут минуты, а после перезапуска сервера АТС сообщит о новых.
 * Откуда приходят: АТС (или мост к ней) на каждый звонок присылает номер и состояние, см. CallsController.
 */
@Injectable()
export class CallsService {
  private readonly calls = new Map<string, Call>();

  event(e: { id?: unknown; phone?: unknown; state?: unknown; line?: unknown; serviceId: number }, now = Date.now()): Call | null {
    let phone: string | null = null;
    try {
      phone = normPhone(String(e.phone ?? ''));
    } catch {
      /* скрытый номер: звонок всё равно показывается */
    }
    const given = String(e.id ?? '').trim().slice(0, 80);
    if (!given && !phone) return null; // ни номера звонка, ни телефона: показывать нечего
    const id = `${e.serviceId}:${given || phone}`;
    const state: CallState = e.state === 'answered' || e.state === 'ended' ? e.state : 'ringing';
    const was = this.calls.get(id);
    // тот же телефон после законченного звонка — это новый звонок; если АТС о конце не сообщает и номера звонка не даёт,
    // то и новый гудок через минуту после прошлого сообщения
    const again = was && state !== 'ended' && (was.state === 'ended' || (!given && state === 'ringing' && now - was.heard > 60_000));
    const same = was && !again ? was : null;
    if (!same && state === 'ended') return null; // конец звонка, о начале которого не знаем
    const call: Call = {
      id,
      serviceId: e.serviceId,
      phone: phone ?? same?.phone ?? null,
      // «звонит» после «ответили» приходит с опозданием: назад состояние не возвращается
      state: same?.state === 'answered' && state === 'ringing' ? 'answered' : state,
      line: e.line == null ? (same?.line ?? null) : String(e.line).slice(0, 40),
      at: same && same.state === state ? same.at : now,
      heard: now,
      takenBy: same?.takenBy ?? null,
      takenAs: same?.takenAs ?? null,
    };
    if (!same) this.calls.delete(id); // новый звонок встаёт в конец, идущий своего места не меняет
    this.calls.set(id, call);
    this.clean(now);
    return call;
  }

  active(serviceId: number, now = Date.now()): Call[] {
    this.clean(now);
    return [...this.calls.values()].filter((c) => c.serviceId === serviceId && c.takenBy == null)
      // тот, с кем оператор уже говорит, первый: на него действуют Alt+1 и Alt+2
      .sort((a, b) => Number(b.state === 'answered') - Number(a.state === 'answered'));
  }

  /** Оператор взял звонок. false: его уже взял другой или звонка больше нет. */
  take(id: string, staffId: number, as: CallKind, serviceId: number): boolean {
    const c = this.calls.get(id);
    if (!c || c.serviceId !== serviceId || (c.takenBy != null && c.takenBy !== staffId)) return false;
    c.takenBy = staffId;
    c.takenAs = as;
    return true;
  }

  private clean(now: number) {
    for (const [k, c] of this.calls) if (now - c.heard > (c.state === 'ended' ? ENDED_MS : FORGET_MS)) this.calls.delete(k);
    while (this.calls.size > MAX) this.calls.delete(this.calls.keys().next().value as string);
  }
}
