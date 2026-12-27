import type { z } from 'zod'
import { authorizeRank, rankIssue } from '../../../packages/domain/src/board-ranks.js'
import type { boardQuery, RankInput } from '../../../packages/contracts/src/boards.js'
import { getBoard } from '../../../packages/domain/src/boards.js'
import type { Routes } from './http.js'
export function registerBoards(routes: Routes) {
  routes.tenant(
    'board.rank',
    ({ tx, actor, params, body, version }) => rankIssue(tx, actor, params.id!, body as RankInput, version),
    ({ tx, actor, params, body }) => authorizeRank(tx, actor, params.id!, body as RankInput),
  )
  routes.tenant('board.get', ({ tx, actor, params, query, secret }) =>
    getBoard(tx, actor, secret, params.id!, query as z.infer<typeof boardQuery>),
  )
}
