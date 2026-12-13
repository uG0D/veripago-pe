import { EventEmitter } from 'node:events';

export interface TenantSseEvent {
  type: 'receipt.updated' | 'order.updated' | 'movement.created' | 'notification.created';
  tenantId: string;
  payload: Record<string, unknown>;
  timestampIso: string;
}

/**
 * Bus de eventos en tiempo real scoped estrictamente por tenant_id para Server-Sent Events (SSE).
 */
export class TenantEventBus {
  private readonly emitter = new EventEmitter();

  constructor() {
    this.emitter.setMaxListeners(500);
  }

  public publish(event: TenantSseEvent): void {
    this.emitter.emit(`tenant:${event.tenantId}`, event);
  }

  public subscribe(tenantId: string, listener: (event: TenantSseEvent) => void): () => void {
    const channel = `tenant:${tenantId}`;
    this.emitter.on(channel, listener);
    return () => {
      this.emitter.off(channel, listener);
    };
  }
}
