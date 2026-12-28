// A turn is built from a freshly authorised selection. The adapter gets no
// database connection, navigation tools, tenant secrets or command handler.
export type AiTurn = {
  deployment: string
  model: string
  max_output_tokens: number
  system: string
  data: Record<string, unknown>
  format: Record<string, unknown>
}
export type TokenCount = { input_tokens: number; output_tokens: number }
export type Inference =
  | { status: 'OK'; content: string; usage: TokenCount }
  | { status: 'INVALID_RESPONSE' | 'UNAVAILABLE' | 'CANCELLED' | 'TIMEOUT'; usage?: TokenCount }

export type AiProvider = (turn: AiTurn, signal?: AbortSignal) => Promise<Inference>
