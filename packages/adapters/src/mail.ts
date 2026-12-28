import { mkdir, writeFile } from 'node:fs/promises'
import nodemailer from 'nodemailer'
import type { Config } from './config.js'

export interface Message {
  id: string
  to: string
  subject: string
  text: string
}
export type Mailer = (message: Message) => Promise<void>
export function createMailer(config: Config): Mailer {
  if (config.sandbox || config.MAIL_MODE === 'file') {
    if (!config.local) throw new Error('File mail is restricted to local profiles')
    return async (message) => {
      if (!/^[a-z0-9-]+$/.test(message.id)) throw new Error('Invalid local mail id')
      const dir = config.sandbox
        ? '.local/sandbox/mail'
        : config.NODE_ENV === 'test'
          ? '.local/test-mail'
          : '.local/mail'
      await mkdir(dir, { recursive: true, mode: 0o700 })
      await writeFile(dir + '/' + message.id + '.json', JSON.stringify(message, null, 2), {
        flag: 'wx',
        mode: 0o600,
      }).catch((e: NodeJS.ErrnoException) => {
        if (e.code !== 'EEXIST') throw e
      })
    }
  }
  const smtp = nodemailer.createTransport({
    host: config.SMTP_HOST,
    port: config.SMTP_PORT,
    secure: config.SMTP_PORT === 465,
    requireTLS: !config.local,
    auth: config.SMTP_USER ? { user: config.SMTP_USER, pass: config.SMTP_PASSWORD } : undefined,
    connectionTimeout: 5000,
    greetingTimeout: 5000,
    socketTimeout: 10000,
    disableFileAccess: true,
    disableUrlAccess: true,
  })
  return async ({ id, to, subject, text }) => {
    const result = await smtp.sendMail({
      messageId: '<' + id + '@' + config.MAIL_FROM.split('@')[1] + '>',
      from: config.MAIL_FROM,
      to,
      subject,
      text,
    })
    if (!result.accepted.length) throw new Error('Mail rejected')
  }
}
