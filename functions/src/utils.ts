import { HttpRequest, HttpResponseInit } from '@azure/functions';
import { AuthError } from './auth.js';
import { eventsTable, initializeTables } from './storage.js';
import { EventEntity, EventConfig, VoteEvent, VotingOption, VotingOptionEntity } from './types.js';

// --- Table initialization (shared across all function files) ---

let tablesInitialized = false;

export async function ensureTables(): Promise<void> {
  if (!tablesInitialized) {
    await initializeTables();
    tablesInitialized = true;
  }
}

// --- Shared error handler ---

export function handleError(error: unknown): HttpResponseInit {
  if (error instanceof AuthError) {
    return { status: error.statusCode, jsonBody: { error: error.message } };
  }
  console.error('Unexpected error:', error);
  return { status: 500, jsonBody: { error: 'Internal server error' } };
}

// --- Entity conversion helpers ---

export function entityToEvent(entity: EventEntity): VoteEvent {
  return {
    id: entity.rowKey,
    name: entity.name,
    createdBy: entity.createdBy,
    createdAt: entity.createdAt,
    status: entity.status,
    config: JSON.parse(entity.config) as EventConfig,
    openedAt: entity.openedAt,
    closedAt: entity.closedAt,
    expiresAt: entity.expiresAt,
    revealedCount: entity.revealedCount,
  };
}

export function getOptionPhotoUrl(eventId: string, optionId: string, hasPhoto?: boolean, photoUpdatedAt?: string): string | undefined {
  if (!hasPhoto) return undefined;
  const versionQuery = photoUpdatedAt ? `?v=${encodeURIComponent(photoUpdatedAt)}` : '';
  return `/api/events/${eventId}/options/${optionId}/photo${versionQuery}`;
}

export function entityToOption(entity: VotingOptionEntity, isOwner?: boolean): VotingOption {
  const optionId = entity.rowKey.replace('option_', '');
  const option: VotingOption = {
    id: optionId,
    eventId: entity.partitionKey,
    title: entity.title,
    description: entity.description,
    order: entity.order,
    createdAt: entity.createdAt,
    photoUrl: getOptionPhotoUrl(entity.partitionKey, optionId, entity.hasPhoto, entity.photoUpdatedAt),
  };
  if (isOwner !== undefined) {
    option.isOwner = isOwner;
  }
  return option;
}

// --- Participant identity & photo helpers ---

export function getDeviceFingerprint(request: HttpRequest): string {
  return request.headers.get('x-device-fingerprint') || 'unknown';
}

export function getSessionId(request: HttpRequest): string | undefined {
  const cookie = request.headers.get('cookie') || '';
  const match = cookie.match(/evote_session=([^;]+)/);
  return match?.[1];
}

export function buildParticipantId(deviceFingerprint: string, sessionId: string): string {
  return `${deviceFingerprint}_${sessionId}`;
}

export function isOptionOwnedByParticipant(
  entity: Pick<VotingOptionEntity, 'ownerId' | 'ownerDeviceFingerprint' | 'ownerSessionId'>,
  deviceFingerprint: string,
  sessionId?: string,
): boolean {
  if (!entity.ownerId && !entity.ownerDeviceFingerprint && !entity.ownerSessionId) {
    return false;
  }
  if (sessionId && entity.ownerId === buildParticipantId(deviceFingerprint, sessionId)) {
    return true;
  }
  if (sessionId && entity.ownerSessionId && entity.ownerSessionId === sessionId) {
    return true;
  }
  if (deviceFingerprint && deviceFingerprint !== 'unknown' && entity.ownerDeviceFingerprint === deviceFingerprint) {
    return true;
  }
  return false;
}

const ALLOWED_PHOTO_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const MAX_PHOTO_BYTES = 5 * 1024 * 1024; // 5 MB

export function parsePhotoDataUrl(
  dataUrl: string,
): { buffer: Buffer; contentType: string } | { error: string } {
  const match = dataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/);
  if (!match) {
    return { error: 'Invalid photo format. Expected a base64 image data URL.' };
  }
  const contentType = match[1].toLowerCase();
  if (!ALLOWED_PHOTO_TYPES.has(contentType)) {
    return { error: 'Unsupported image type. Use JPEG, PNG, WebP, or GIF.' };
  }
  const buffer = Buffer.from(match[2], 'base64');
  if (buffer.length === 0) {
    return { error: 'Photo data is empty.' };
  }
  if (buffer.length > MAX_PHOTO_BYTES) {
    return { error: 'Photo must be 5 MB or smaller.' };
  }
  return { buffer, contentType };
}

// --- Config parsing helper ---

export function parseEventConfig(entity: EventEntity): EventConfig {
  return JSON.parse(entity.config) as EventConfig;
}

// --- Common event fetch + ownership check ---

export async function getEventEntity(eventId: string): Promise<EventEntity | HttpResponseInit> {
  try {
    return await eventsTable.getEntity<EventEntity>('event', eventId);
  } catch (err: any) {
    if (err.statusCode === 404) {
      return { status: 404, jsonBody: { error: 'Event not found' } };
    }
    throw err;
  }
}

export async function getOwnedEventEntity(eventId: string, userId: string): Promise<EventEntity | HttpResponseInit> {
  const result = await getEventEntity(eventId);
  if (isErrorResponse(result)) return result;
  if (result.createdBy !== userId) {
    return { status: 403, jsonBody: { error: 'You are not the votekeeper for this event' } };
  }
  return result;
}

export function isErrorResponse(result: unknown): result is HttpResponseInit {
  return typeof result === 'object' && result !== null && 'status' in result && typeof (result as any).status === 'number';
}
