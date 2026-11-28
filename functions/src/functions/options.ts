import { app, HttpRequest, HttpResponseInit, InvocationContext } from '@azure/functions';
import { requireVotekeeper } from '../auth.js';
import { votingOptionsTable, votesTable, uploadOptionPhoto, downloadOptionPhoto, deleteOptionPhoto } from '../storage.js';
import { CreateOptionRequest, UpdateOptionRequest, VotingOptionEntity, VotingOption, VoteEntity, EventEntity } from '../types.js';
import {
  ensureTables,
  handleError,
  entityToOption,
  getEventEntity,
  getOwnedEventEntity,
  isErrorResponse,
  parseEventConfig,
  getDeviceFingerprint,
  getSessionId,
  buildParticipantId,
  isOptionOwnedByParticipant,
  parsePhotoDataUrl,
} from '../utils.js';
import { v4 as uuidv4 } from 'uuid';

function isParticipantRequest(request: HttpRequest): boolean {
  return request.headers.has('x-device-fingerprint');
}

function isEventExpired(event: EventEntity): boolean {
  if (!event.expiresAt || event.status === 'complete') return false;
  return new Date(event.expiresAt) < new Date();
}

// POST /api/events/{eventId}/options - Add a voting option (votekeeper or participant)
async function addOption(request: HttpRequest, context: InvocationContext): Promise<HttpResponseInit> {
  try {
    await ensureTables();
    const eventId = request.params.eventId;
    const participantMode = isParticipantRequest(request);

    let event: EventEntity;
    let deviceFingerprint = 'unknown';
    let sessionId: string | undefined;
    let isNewSession = false;

    if (participantMode) {
      const result = await getEventEntity(eventId);
      if (isErrorResponse(result)) return result;
      event = result;

      if (isEventExpired(event)) {
        return { status: 410, jsonBody: { error: 'This event has expired' } };
      }

      const config = parseEventConfig(event);
      if (!config.allowParticipantEntries) {
        return { status: 403, jsonBody: { error: 'Participant entry submissions are not enabled for this event' } };
      }

      deviceFingerprint = getDeviceFingerprint(request);
      sessionId = getSessionId(request);
      if ((!deviceFingerprint || deviceFingerprint === 'unknown') && !sessionId) {
        return { status: 400, jsonBody: { error: 'Device identifier is required' } };
      }
      if (!sessionId) {
        sessionId = uuidv4();
        isNewSession = true;
      }
    } else {
      const user = await requireVotekeeper(request);
      const result = await getOwnedEventEntity(eventId, user.userDetails.toLowerCase());
      if (isErrorResponse(result)) return result;
      event = result;
    }

    // Can add options during setup or open
    if (event.status !== 'setup' && event.status !== 'open') {
      return { status: 400, jsonBody: { error: 'Can only add options during setup or while voting is open' } };
    }

    const body = await request.json() as CreateOptionRequest;
    if (!body.title || body.title.trim().length === 0) {
      return { status: 400, jsonBody: { error: 'Option title is required' } };
    }
    if (body.title.length > 200) {
      return { status: 400, jsonBody: { error: 'Option title must be 200 characters or less' } };
    }
    if (body.description && body.description.length > 500) {
      return { status: 400, jsonBody: { error: 'Option description must be 500 characters or less' } };
    }

    const config = parseEventConfig(event);
    if (participantMode && config.requireEntryPhoto && !body.photoDataUrl) {
      return { status: 400, jsonBody: { error: 'A photo is required for entries in this event' } };
    }

    let parsedPhoto: { buffer: Buffer; contentType: string } | undefined;
    if (body.photoDataUrl) {
      const photoResult = parsePhotoDataUrl(body.photoDataUrl);
      if ('error' in photoResult) {
        return { status: 400, jsonBody: { error: photoResult.error } };
      }
      parsedPhoto = photoResult;
    }

    // Determine next order and check 1-entry-per-device limit for participants
    let maxOrder = 0;
    const existingOptions = votingOptionsTable.listEntities<VotingOptionEntity>({
      queryOptions: { filter: `PartitionKey eq '${eventId}'` },
    });
    for await (const opt of existingOptions) {
      if (opt.order > maxOrder) maxOrder = opt.order;
      if (participantMode && isOptionOwnedByParticipant(opt, deviceFingerprint, sessionId)) {
        return { status: 409, jsonBody: { error: 'You can only submit one entry per device' } };
      }
    }

    const optionId = uuidv4();
    const now = new Date().toISOString();

    if (parsedPhoto) {
      await uploadOptionPhoto(eventId, optionId, parsedPhoto.buffer, parsedPhoto.contentType);
    }

    const entity: VotingOptionEntity = {
      partitionKey: eventId,
      rowKey: `option_${optionId}`,
      title: body.title.trim(),
      description: body.description?.trim(),
      order: maxOrder + 1,
      createdAt: now,
      ...(parsedPhoto
        ? {
            hasPhoto: true,
            photoContentType: parsedPhoto.contentType,
            photoUpdatedAt: now,
          }
        : {}),
      ...(participantMode && sessionId
        ? {
            ownerId: buildParticipantId(deviceFingerprint, sessionId),
            ownerDeviceFingerprint: deviceFingerprint,
            ownerSessionId: sessionId,
          }
        : {}),
    };

    await votingOptionsTable.createEntity(entity);

    const headers: Record<string, string> = {};
    if (participantMode && isNewSession && sessionId) {
      headers['Set-Cookie'] = `evote_session=${sessionId}; Path=/; SameSite=Lax; Max-Age=86400`;
    }

    return {
      status: 201,
      headers,
      jsonBody: entityToOption(entity, participantMode ? true : undefined),
    };
  } catch (error) {
    return handleError(error);
  }
}

// GET /api/events/{eventId}/options - List options for an event
async function listOptions(request: HttpRequest, context: InvocationContext): Promise<HttpResponseInit> {
  try {
    await ensureTables();
    const eventId = request.params.eventId;
    const participantMode = isParticipantRequest(request);
    const deviceFingerprint = getDeviceFingerprint(request);
    const sessionId = getSessionId(request);

    // Public endpoint - anyone with the event code can see options
    const options: VotingOption[] = [];
    const entities = votingOptionsTable.listEntities<VotingOptionEntity>({
      queryOptions: { filter: `PartitionKey eq '${eventId}'` },
    });
    for await (const entity of entities) {
      const isOwner = participantMode || sessionId
        ? isOptionOwnedByParticipant(entity, deviceFingerprint, sessionId)
        : undefined;
      options.push(entityToOption(entity, isOwner));
    }

    options.sort((a, b) => a.order - b.order);

    return { jsonBody: options };
  } catch (error) {
    return handleError(error);
  }
}

// PATCH /api/events/{eventId}/options/{optionId} - Update an option (votekeeper or owner participant)
async function updateOption(request: HttpRequest, context: InvocationContext): Promise<HttpResponseInit> {
  try {
    await ensureTables();
    const eventId = request.params.eventId;
    const optionId = request.params.optionId;
    const participantMode = isParticipantRequest(request);

    let event: EventEntity;
    let deviceFingerprint = 'unknown';
    let sessionId: string | undefined;

    if (participantMode) {
      const result = await getEventEntity(eventId);
      if (isErrorResponse(result)) return result;
      event = result;

      if (isEventExpired(event)) {
        return { status: 410, jsonBody: { error: 'This event has expired' } };
      }

      const config = parseEventConfig(event);
      if (!config.allowParticipantEntries) {
        return { status: 403, jsonBody: { error: 'Participant entry submissions are not enabled for this event' } };
      }

      deviceFingerprint = getDeviceFingerprint(request);
      sessionId = getSessionId(request);
    } else {
      const user = await requireVotekeeper(request);
      const result = await getOwnedEventEntity(eventId, user.userDetails.toLowerCase());
      if (isErrorResponse(result)) return result;
      event = result;
    }

    // Can update during setup or open
    if (event.status !== 'setup' && event.status !== 'open') {
      return { status: 400, jsonBody: { error: 'Can only update options during setup or while voting is open' } };
    }

    const body = await request.json() as UpdateOptionRequest;

    let entity: VotingOptionEntity;
    try {
      entity = await votingOptionsTable.getEntity<VotingOptionEntity>(eventId, `option_${optionId}`);
    } catch (err: any) {
      if (err.statusCode === 404) {
        return { status: 404, jsonBody: { error: 'Option not found' } };
      }
      throw err;
    }

    if (participantMode && !isOptionOwnedByParticipant(entity, deviceFingerprint, sessionId)) {
      return { status: 403, jsonBody: { error: 'You can only edit your own entry' } };
    }

    if (body.title !== undefined) {
      if (body.title.trim().length === 0) {
        return { status: 400, jsonBody: { error: 'Option title is required' } };
      }
      if (body.title.length > 200) {
        return { status: 400, jsonBody: { error: 'Option title must be 200 characters or less' } };
      }
      entity.title = body.title.trim();
    }
    if (body.description !== undefined) {
      if (body.description.length > 500) {
        return { status: 400, jsonBody: { error: 'Option description must be 500 characters or less' } };
      }
      entity.description = body.description.trim();
    }
    if (!participantMode && body.order !== undefined) {
      entity.order = body.order;
    }

    const config = parseEventConfig(event);
    if (participantMode && config.requireEntryPhoto) {
      const willHavePhoto = body.photoDataUrl ? true : body.removePhoto ? false : Boolean(entity.hasPhoto);
      if (!willHavePhoto) {
        return { status: 400, jsonBody: { error: 'A photo is required for entries in this event' } };
      }
    }

    if (body.photoDataUrl) {
      const photoResult = parsePhotoDataUrl(body.photoDataUrl);
      if ('error' in photoResult) {
        return { status: 400, jsonBody: { error: photoResult.error } };
      }
      await uploadOptionPhoto(eventId, optionId, photoResult.buffer, photoResult.contentType);
      entity.hasPhoto = true;
      entity.photoContentType = photoResult.contentType;
      entity.photoUpdatedAt = new Date().toISOString();
    } else if (body.removePhoto) {
      await deleteOptionPhoto(eventId, optionId);
      entity.hasPhoto = false;
      entity.photoContentType = '';
      entity.photoUpdatedAt = '';
    }

    await votingOptionsTable.updateEntity(entity, 'Merge');

    return { jsonBody: entityToOption(entity, participantMode ? true : undefined) };
  } catch (error) {
    return handleError(error);
  }
}

// DELETE /api/events/{eventId}/options/{optionId} - Delete an option (votekeeper or owner participant)
async function deleteOption(request: HttpRequest, context: InvocationContext): Promise<HttpResponseInit> {
  try {
    await ensureTables();
    const eventId = request.params.eventId;
    const optionId = request.params.optionId;
    const participantMode = isParticipantRequest(request);

    let event: EventEntity;
    let deviceFingerprint = 'unknown';
    let sessionId: string | undefined;

    if (participantMode) {
      const result = await getEventEntity(eventId);
      if (isErrorResponse(result)) return result;
      event = result;

      if (isEventExpired(event)) {
        return { status: 410, jsonBody: { error: 'This event has expired' } };
      }

      const config = parseEventConfig(event);
      if (!config.allowParticipantEntries) {
        return { status: 403, jsonBody: { error: 'Participant entry submissions are not enabled for this event' } };
      }

      deviceFingerprint = getDeviceFingerprint(request);
      sessionId = getSessionId(request);
    } else {
      const user = await requireVotekeeper(request);
      const result = await getOwnedEventEntity(eventId, user.userDetails.toLowerCase());
      if (isErrorResponse(result)) return result;
      event = result;
    }

    // Can delete during setup or open
    if (event.status !== 'setup' && event.status !== 'open') {
      return { status: 400, jsonBody: { error: 'Can only delete options during setup or while voting is open' } };
    }

    let entity: VotingOptionEntity;
    try {
      entity = await votingOptionsTable.getEntity<VotingOptionEntity>(eventId, `option_${optionId}`);
    } catch (err: any) {
      if (err.statusCode === 404) {
        return { status: 404, jsonBody: { error: 'Option not found' } };
      }
      throw err;
    }

    if (participantMode && !isOptionOwnedByParticipant(entity, deviceFingerprint, sessionId)) {
      return { status: 403, jsonBody: { error: 'You can only delete your own entry' } };
    }

    await votingOptionsTable.deleteEntity(eventId, `option_${optionId}`);
    await deleteOptionPhoto(eventId, optionId);

    // Clean up any votes cast for this option so vote counts stay consistent
    const votes = votesTable.listEntities<VoteEntity>({
      queryOptions: { filter: `PartitionKey eq '${eventId}' and optionId eq '${optionId}'` },
    });
    for await (const vote of votes) {
      await votesTable.deleteEntity(vote.partitionKey, vote.rowKey);
    }

    return { status: 204 };
  } catch (error) {
    return handleError(error);
  }
}

// GET /api/events/{eventId}/options/{optionId}/photo - Serve option photo from Blob Storage
async function getOptionPhoto(request: HttpRequest, context: InvocationContext): Promise<HttpResponseInit> {
  try {
    await ensureTables();
    const eventId = request.params.eventId;
    const optionId = request.params.optionId;

    const photo = await downloadOptionPhoto(eventId, optionId);
    if (!photo) {
      return { status: 404, jsonBody: { error: 'Photo not found' } };
    }

    return {
      status: 200,
      headers: {
        'Content-Type': photo.contentType,
        'Cache-Control': 'public, max-age=3600',
      },
      body: new Uint8Array(photo.buffer),
    };
  } catch (error) {
    return handleError(error);
  }
}

// PATCH /api/events/{eventId}/options/reorder - Reorder options
async function reorderOptions(request: HttpRequest, context: InvocationContext): Promise<HttpResponseInit> {
  try {
    await ensureTables();
    const user = await requireVotekeeper(request);
    const eventId = request.params.eventId;

    const result = await getOwnedEventEntity(eventId, user.userDetails.toLowerCase());
    if (isErrorResponse(result)) return result;
    const event = result;

    if (event.status !== 'setup' && event.status !== 'open') {
      return { status: 400, jsonBody: { error: 'Can only reorder options during setup or while voting is open' } };
    }

    const body = await request.json() as { optionIds: string[] };
    if (!Array.isArray(body.optionIds) || body.optionIds.length === 0) {
      return { status: 400, jsonBody: { error: 'optionIds array is required' } };
    }

    // Update each option's order based on position in array
    const updates: Promise<any>[] = [];
    for (let i = 0; i < body.optionIds.length; i++) {
      updates.push(
        votingOptionsTable.updateEntity(
          { partitionKey: eventId, rowKey: `option_${body.optionIds[i]}`, order: i + 1 },
          'Merge',
        ),
      );
    }
    await Promise.all(updates);

    return { jsonBody: { success: true } };
  } catch (error) {
    return handleError(error);
  }
}

// Register routes
app.http('addOption', {
  methods: ['POST'],
  authLevel: 'anonymous',
  route: 'events/{eventId}/options',
  handler: addOption,
});

app.http('listOptions', {
  methods: ['GET'],
  authLevel: 'anonymous',
  route: 'events/{eventId}/options',
  handler: listOptions,
});

app.http('updateOption', {
  methods: ['PATCH'],
  authLevel: 'anonymous',
  route: 'events/{eventId}/options/{optionId}',
  handler: updateOption,
});

app.http('deleteOption', {
  methods: ['DELETE'],
  authLevel: 'anonymous',
  route: 'events/{eventId}/options/{optionId}',
  handler: deleteOption,
});

app.http('getOptionPhoto', {
  methods: ['GET'],
  authLevel: 'anonymous',
  route: 'events/{eventId}/options/{optionId}/photo',
  handler: getOptionPhoto,
});

app.http('reorderOptions', {
  methods: ['PATCH'],
  authLevel: 'anonymous',
  route: 'events/{eventId}/options/reorder',
  handler: reorderOptions,
});
