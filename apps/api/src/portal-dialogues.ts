import { aiRuntime } from '../../../packages/adapters/src/ai-runtime.js'
import type {
  DialogueStart,
  DialogueMessage,
  DialogueTransfer,
  DialogueLink,
} from '../../../packages/contracts/src/portal-dialogues.js'
import {
  startDialogue,
  nextQuestion,
  transferDialogue,
  confirmDialogue,
} from '../../../packages/domain/src/portal-dialogues.js'
import { requestLink, readDialogue, readTranscript } from '../../../packages/domain/src/dialogue-read.js'
import { ownDialogue } from '../../../packages/domain/src/dialogue-state.js'
import { requirePortal } from '../../../packages/domain/src/service-access.js'
import type { Routes, Authorize } from './http.js'

export function registerPortalDialogues(routes: Routes) {
  const runtime = aiRuntime(routes.services.config)
  const owner: Authorize = ({ tx, actor, params }) => ownDialogue(tx, actor, params.slug!, params.id!)
  routes.tenant(
    'portal.dialogueStart',
    ({ tx, actor, params, body }) => startDialogue(tx, actor, runtime, params.slug!, body as DialogueStart),
    ({ tx, actor, params }) => requirePortal(tx, actor, params.slug!),
  )
  routes.tenant('portal.dialogue', ({ tx, actor, params }) =>
    readDialogue(tx, actor, runtime, params.slug!, params.id!),
  )
  routes.tenant(
    'portal.dialogueMessage',
    ({ tx, actor, params, body, version }) =>
      nextQuestion(tx, actor, runtime, params.slug!, params.id!, body as DialogueMessage, version),
    owner,
  )
  routes.tenant(
    'portal.dialogueTransfer',
    ({ tx, actor, params, version }) => transferDialogue(tx, actor, params.slug!, params.id!, version),
    owner,
  )
  routes.tenant(
    'portal.dialogueConfirm',
    ({ tx, actor, params, body, version }) =>
      confirmDialogue(tx, actor, runtime, params.slug!, params.id!, body as DialogueTransfer, version),
    owner,
    ({ tx, actor, params }, result) => requestLink(tx, actor, params.slug!, (result as DialogueLink).id),
  )
  routes.tenant('service.dialogue', ({ tx, actor, params }) => readTranscript(tx, actor, params.id!))
}
