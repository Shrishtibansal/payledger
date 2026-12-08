import { Injectable } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { EventPayload, EventType } from './event.entity';

export type EmitHook = (
  manager: EntityManager,
  merchantId: string,
  event: EventPayload,
) => Promise<void>;

/**
 * Records an event INSIDE the caller's transaction (the transactional outbox, Section 8):
 * the event exists if and only if the business change committed. The webhooks module registers
 * a hook that adds the delivery rows in that same transaction, so a crash can never lose a
 * notification or announce something that was rolled back.
 */
@Injectable()
export class EventsService {
  private readonly hooks: EmitHook[] = [];

  /** Lets another module act in the same transaction without a circular import. */
  onEmit(hook: EmitHook): void {
    this.hooks.push(hook);
  }

  async emit(
    manager: EntityManager,
    merchantId: string,
    type: EventType,
    object: Record<string, unknown>,
  ): Promise<EventPayload> {
    // The payload is built in SQL so `created` matches the row's created_at exactly.
    // Events are append-only, so the row must be complete on INSERT.
    const [{ payload }]: { payload: EventPayload }[] = await manager.query(
      `WITH new_id AS (SELECT gen_random_uuid() AS id)
       INSERT INTO events (id, merchant_id, type, payload)
       SELECT id, $1, $2::text, jsonb_build_object(
                'id', id, 'object', 'event', 'type', $2::text,
                'created', floor(extract(epoch FROM now()))::bigint,
                'data', jsonb_build_object('object', $3::jsonb))
         FROM new_id
       RETURNING payload`,
      [merchantId, type, JSON.stringify(object)],
    );
    for (const hook of this.hooks) await hook(manager, merchantId, payload);
    return payload;
  }
}
