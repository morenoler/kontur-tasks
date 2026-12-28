import { CreateBucketCommand, HeadBucketCommand, S3ServiceException } from '@aws-sdk/client-s3'
import { objectClient, prepareBucket } from '../packages/adapters/src/objects.js'
import { readConfig } from '../packages/adapters/src/config.js'

const config = readConfig()
const client = objectClient(config)
const Bucket = config.S3_BUCKET
try {
  try {
    await client.send(new HeadBucketCommand({ Bucket }))
  } catch (error) {
    if (!(error instanceof S3ServiceException && error.$metadata.httpStatusCode === 404)) throw error
    await client.send(new CreateBucketCommand({ Bucket }))
  }
  await prepareBucket(client, Bucket)
  console.log('Версионирование файлов включено.')
} catch {
  console.error('Проверьте адрес S3 и права создания и версионирования бакета.')
  process.exitCode = 1
} finally {
  client.destroy()
}
