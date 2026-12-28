export const channelKinds = ['EMAIL', 'CHAT', 'WIDGET'] as const
export const messageStates = ['QUARANTINED', 'FAILED', 'PROCESSED'] as const
export const messageReasons = [
  'UNVERIFIED_SENDER',
  'UNKNOWN_SENDER',
  'CHANNEL_DISABLED',
  'THREAD_REQUIRED',
  'THREAD_NOT_FOUND',
  'FORM_CHANGED',
  'INVALID_FORM',
  'ROUTING_FAILED',
] as const
export const maxChannelBytes = 262144
