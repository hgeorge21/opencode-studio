import type { StudioEvent } from '@opencode-studio/shared';

type EventListener = (event: StudioEvent) => void;

export class StudioEventBus {
  private readonly listeners = new Set<EventListener>();
  private readonly recentBuffer: StudioEvent[] = [];
  private readonly maxBuffer = 100;

  subscribe(listener: EventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  publish(type: StudioEvent['type'], payload: unknown): StudioEvent {
    const event: StudioEvent = {
      type,
      timestamp: new Date().toISOString(),
      payload,
    };
    this.recentBuffer.push(event);
    if (this.recentBuffer.length > this.maxBuffer) {
      this.recentBuffer.shift();
    }
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // Ignore individual listener errors so fan-out continues.
      }
    }
    return event;
  }

  getEventsSince(isoTimestamp?: string | null): StudioEvent[] {
    if (!isoTimestamp) return [];
    return this.recentBuffer.filter((e) => e.timestamp > isoTimestamp);
  }
}
