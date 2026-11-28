import { describe, it, expect } from 'vitest';
import {
  buildParticipantId,
  entityToOption,
  getOptionPhotoUrl,
  isOptionOwnedByParticipant,
  parsePhotoDataUrl,
} from '../utils.js';
import type { VotingOptionEntity } from '../types.js';

describe('Photo Data URL Parsing', () => {
  const sampleBase64 = Buffer.from('fake-image-binary-content').toString('base64');

  it('parses valid JPEG, PNG, WebP, and GIF data URLs', () => {
    for (const mime of ['image/jpeg', 'image/png', 'image/webp', 'image/gif']) {
      const result = parsePhotoDataUrl(`data:${mime};base64,${sampleBase64}`);
      expect('buffer' in result).toBe(true);
      if ('buffer' in result) {
        expect(result.contentType).toBe(mime);
        expect(result.buffer.toString()).toBe('fake-image-binary-content');
      }
    }
  });

  it('rejects malformed data URLs', () => {
    const result = parsePhotoDataUrl('not-a-data-url');
    expect('error' in result).toBe(true);
  });

  it('rejects unsupported MIME types', () => {
    const result = parsePhotoDataUrl(`data:image/svg+xml;base64,${sampleBase64}`);
    expect('error' in result).toBe(true);
    if ('error' in result) {
      expect(result.error).toContain('Unsupported image type');
    }
  });
});

describe('Option Photo URL and Entity Mapping', () => {
  it('returns undefined photoUrl when option has no photo', () => {
    expect(getOptionPhotoUrl('ABCD', 'opt-1', false)).toBeUndefined();
    expect(getOptionPhotoUrl('ABCD', 'opt-1', undefined)).toBeUndefined();
  });

  it('returns versioned photo endpoint URL when option has a photo', () => {
    const url = getOptionPhotoUrl('ABCD', 'opt-1', true, '2026-11-27T00:00:00.000Z');
    expect(url).toBe('/api/events/ABCD/options/opt-1/photo?v=2026-11-27T00%3A00%3A00.000Z');
  });

  it('maps VotingOptionEntity with photoUrl and isOwner', () => {
    const entity: VotingOptionEntity = {
      partitionKey: 'ABCD',
      rowKey: 'option_opt-123',
      title: 'Gingerbread House',
      description: 'With peppermint roof',
      order: 2,
      createdAt: '2026-11-27T00:00:00.000Z',
      hasPhoto: true,
      photoContentType: 'image/jpeg',
      photoUpdatedAt: '2026-11-27T01:00:00.000Z',
    };

    const mapped = entityToOption(entity, true);
    expect(mapped).toEqual({
      id: 'opt-123',
      eventId: 'ABCD',
      title: 'Gingerbread House',
      description: 'With peppermint roof',
      order: 2,
      createdAt: '2026-11-27T00:00:00.000Z',
      photoUrl: '/api/events/ABCD/options/opt-123/photo?v=2026-11-27T01%3A00%3A00.000Z',
      isOwner: true,
    });
  });
});

describe('Participant Entry Ownership & One-Entry-Per-Device Rules', () => {
  const ownedEntity = {
    ownerId: buildParticipantId('fp-device-1', 'sess-1'),
    ownerDeviceFingerprint: 'fp-device-1',
    ownerSessionId: 'sess-1',
  };

  it('recognizes owner by matching fingerprint + session', () => {
    expect(isOptionOwnedByParticipant(ownedEntity, 'fp-device-1', 'sess-1')).toBe(true);
  });

  it('recognizes owner by matching device fingerprint even before session cookie is sent', () => {
    expect(isOptionOwnedByParticipant(ownedEntity, 'fp-device-1', undefined)).toBe(true);
  });

  it('recognizes owner by matching session cookie', () => {
    expect(isOptionOwnedByParticipant(ownedEntity, 'unknown', 'sess-1')).toBe(true);
  });

  it('rejects a different device and session', () => {
    expect(isOptionOwnedByParticipant(ownedEntity, 'fp-device-2', 'sess-2')).toBe(false);
  });

  it('returns false for votekeeper-created options that have no participant owner fields', () => {
    expect(isOptionOwnedByParticipant({}, 'fp-device-1', 'sess-1')).toBe(false);
  });
});
