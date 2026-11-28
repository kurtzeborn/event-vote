import { TableClient } from '@azure/data-tables';
import { BlobServiceClient } from '@azure/storage-blob';

const connectionString = process.env.AZURE_STORAGE_CONNECTION_STRING || 'UseDevelopmentStorage=true';
const PHOTOS_CONTAINER = 'entry-photos';

function getTableClient(tableName: string): TableClient {
  return TableClient.fromConnectionString(connectionString, tableName);
}

const blobServiceClient = BlobServiceClient.fromConnectionString(connectionString);
if (
  connectionString.includes('UseDevelopmentStorage=true') ||
  connectionString.includes('127.0.0.1') ||
  connectionString.includes('localhost')
) {
  (blobServiceClient as any).pipeline?._corePipeline?.addPolicy(
    {
      name: 'azuriteApiVersionPolicy',
      sendRequest(req: any, next: any) {
        req.headers.set('x-ms-version', '2024-08-04');
        return next(req);
      },
    },
    { afterPhase: 'Serialize' },
  );
}
export const entryPhotosContainer = blobServiceClient.getContainerClient(PHOTOS_CONTAINER);

export async function initializeTables(): Promise<void> {
  const tableNames = ['events', 'votingoptions', 'votes', 'votekeepers'];
  for (const tableName of tableNames) {
    const client = getTableClient(tableName);
    try {
      await client.createTable();
      console.log(`Created table: ${tableName}`);
    } catch (error: any) {
      if (error.statusCode !== 409) throw error;
    }
  }

  try {
    await entryPhotosContainer.createIfNotExists();
  } catch (error: any) {
    if (error.statusCode !== 409) throw error;
  }
}

function getPhotoBlobName(eventId: string, optionId: string): string {
  return `${eventId}/${optionId}`;
}

export async function uploadOptionPhoto(
  eventId: string,
  optionId: string,
  buffer: Buffer,
  contentType: string,
): Promise<void> {
  const blockBlobClient = entryPhotosContainer.getBlockBlobClient(getPhotoBlobName(eventId, optionId));
  await blockBlobClient.uploadData(buffer, {
    blobHTTPHeaders: { blobContentType: contentType },
  });
}

export async function downloadOptionPhoto(
  eventId: string,
  optionId: string,
): Promise<{ buffer: Buffer; contentType: string } | null> {
  const blockBlobClient = entryPhotosContainer.getBlockBlobClient(getPhotoBlobName(eventId, optionId));
  try {
    const buffer = await blockBlobClient.downloadToBuffer();
    const properties = await blockBlobClient.getProperties();
    return {
      buffer,
      contentType: properties.contentType || 'image/jpeg',
    };
  } catch (error: any) {
    if (error.statusCode === 404 || error.code === 'BlobNotFound') {
      return null;
    }
    throw error;
  }
}

export async function deleteOptionPhoto(eventId: string, optionId: string): Promise<void> {
  const blockBlobClient = entryPhotosContainer.getBlockBlobClient(getPhotoBlobName(eventId, optionId));
  await blockBlobClient.deleteIfExists();
}

export async function deleteEventPhotos(eventId: string): Promise<void> {
  const prefix = `${eventId}/`;
  for await (const blob of entryPhotosContainer.listBlobsFlat({ prefix })) {
    await entryPhotosContainer.deleteBlob(blob.name);
  }
}

export const eventsTable = getTableClient('events');
export const votingOptionsTable = getTableClient('votingoptions');
export const votesTable = getTableClient('votes');
export const votekeepersTable = getTableClient('votekeepers');
