import type { z } from 'zod'
import type { boardQuery } from '../../../packages/contracts/src/boards.js'
import { getBoard } from '../../../packages/domain/src/boards.js'
import type { Routes } from './http.js'
export function registerBoards(routes: Routes) {
  routes.tenant('board.get', ({ tx, actor, params, query, secret }) =>
    getBoard(tx, actor, secret, params.id!, query as z.infer<typeof boardQuery>),
  )
}
