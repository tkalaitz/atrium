import { EventEmitter } from 'node:events';
import type {
  AtriumSettings,
  MentionEventPayload,
  Message,
  Participant,
  Room,
  Task,
} from './types.js';

export interface AtriumEventMap {
  mention: [payload: MentionEventPayload];
  'room:created': [payload: { room: Room }];
  'room:updated': [payload: { room: Room }];
  'room:deleted': [payload: { roomSlug: string }];
  'message:created': [payload: { roomSlug: string; message: Message }];
  'plan:updated': [
    payload: {
      roomSlug: string;
      plan_markdown: string;
      updated_at: string;
      updated_by: string;
    },
  ];
  'task:created': [payload: { roomSlug: string; task: Task }];
  'task:updated': [payload: { roomSlug: string; task: Task }];
  'task:deleted': [payload: { roomSlug: string; taskId: number }];
  'participants:updated': [payload: { participants: Participant[] }];
  'settings:updated': [payload: { settings: AtriumSettings }];
  'handoffs:updated': [payload: { roomSlug: string }];
  'agents:working': [payload: { roomSlug: string; agents: string[] }];
  'away:updated': [payload: { away: { enabled: boolean; until: string | null } }];
}

class AtriumEventBus extends EventEmitter {
  override emit<K extends keyof AtriumEventMap>(
    eventName: K,
    ...args: AtriumEventMap[K]
  ): boolean {
    return super.emit(eventName, ...args);
  }

  override on<K extends keyof AtriumEventMap>(
    eventName: K,
    listener: (...args: AtriumEventMap[K]) => void
  ): this {
    return super.on(eventName, listener);
  }
}

export const atriumEvents = new AtriumEventBus();
atriumEvents.setMaxListeners(50);
