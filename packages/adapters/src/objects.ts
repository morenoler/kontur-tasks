import { createHash } from 'node:crypto'
import {
  DeleteObjectCommand,
  GetBucketVersioningCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutBucketVersioningCommand,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from '@aws-sdk/client-s3'
import type { Config } from './config.js'

export function objectClient(config: Config) {
  return new S3Client({
    credentials: { accessKeyId: config.S3_ACCESS_KEY, secretAccessKey: config.S3_SECRET_KEY },
    endpoint: config.S3_ENDPOINT,
    region: 'us-east-1',
    forcePathStyle: true,
    maxAttempts: 1,
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  })
}

export async function prepareBucket(client: S3Client, Bucket: string) {
  await client.send(
    new PutBucketVersioningCommand({ Bucket, VersioningConfiguration: { Status: 'Enabled' } }),
  )
  const result = await client.send(new GetBucketVersioningCommand({ Bucket }))
  if (result.Status !== 'Enabled') throw Error('Object versions required')
}
export class ObjectMismatch extends Error {
  constructor() {
    super('Object integrity check failed')
  }
}

export function privateStore(config: Config, client = objectClient(config)) {
  const Bucket = config.S3_BUCKET
  const options = () => ({ abortSignal: AbortSignal.timeout(12000) })
  const valid = (version: string | undefined) => {
    if (!version || version === 'null') throw Error('Object versions required')
    return version
  }
  async function get(Key: string, VersionId: string, size: number, sha256: string) {
    const result = await client.send(
      new GetObjectCommand({ Bucket, Key, VersionId: valid(VersionId) }),
      options(),
    )
    if (!result.Body) throw new ObjectMismatch()
    if (result.ContentLength !== size || result.VersionId !== VersionId) {
      if ('destroy' in result.Body) result.Body.destroy()
      else await result.Body.transformToWebStream().cancel()
      throw new ObjectMismatch()
    }
    const data = Buffer.from(await result.Body.transformToByteArray())
    if (data.length !== size || createHash('sha256').update(data).digest('hex') !== sha256)
      throw new ObjectMismatch()
    return data
  }
  async function find(Key: string) {
    try {
      const result = await client.send(new HeadObjectCommand({ Bucket, Key }), options())
      return valid(result.VersionId)
    } catch (error) {
      if (error instanceof S3ServiceException && error.$metadata.httpStatusCode === 404) return null
      throw error
    }
  }
  async function put(Key: string, Body: Buffer, sha256: string) {
    if (createHash('sha256').update(Body).digest('hex') !== sha256) throw new ObjectMismatch()
    const versioning = await client.send(new GetBucketVersioningCommand({ Bucket }), options())
    if (versioning.Status !== 'Enabled') throw Error('Object versions required')
    try {
      const response = await client.send(
        new PutObjectCommand({
          Bucket,
          Key,
          Body,
          ContentType: 'application/octet-stream',
          IfNoneMatch: '*',
          ChecksumSHA256: Buffer.from(sha256, 'hex').toString('base64'),
        }),
        options(),
      )
      return valid(response.VersionId)
    } catch (error) {
      if (!(error instanceof S3ServiceException) || error.$metadata.httpStatusCode !== 412) throw error
      // The previous response may have been lost. Never overwrite an existing
      // version, even when the caller tries the same reservation again.
      const current = await find(Key)
      if (!current) throw error
      await get(Key, current, Body.length, sha256)
      return current
    }
  }
  async function remove(Key: string, VersionId: string) {
    await client.send(new DeleteObjectCommand({ Bucket, Key, VersionId: valid(VersionId) }), options())
  }
  return { get, find, put, remove, close: () => client.destroy() }
}
export type ObjectStore = ReturnType<typeof privateStore>
