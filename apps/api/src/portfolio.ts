import type { PageQuery } from '../../../packages/contracts/src/access.js'
import type {
  ProgramInput,
  ProgramEdit,
  ProgramsQuery,
  IncrementQuery,
  IncrementInput,
  PeriodInput,
  TeamAnswer,
} from '../../../packages/contracts/src/portfolio-model.js'
import {
  authorizeProgram,
  createProgram,
  editProgram,
  getProgram,
  listPrograms,
} from '../../../packages/domain/src/portfolio-programs.js'
import { increments } from '../../../packages/domain/src/portfolio-access.js'
import { getPeriod } from '../../../packages/domain/src/portfolio-read.js'
import {
  authorizePeriod,
  savePeriod,
  authorizeAnswer,
  answerCommitment,
} from '../../../packages/domain/src/portfolio-write.js'
import { baselineHistory, answerHistory } from '../../../packages/domain/src/portfolio-history.js'
import type { Routes } from './http.js'

export function registerPortfolio(routes: Routes) {
  routes.tenant('portfolio.programs', ({ tx, actor, secret, query }) =>
    listPrograms(tx, actor, secret, query as ProgramsQuery),
  )
  routes.tenant(
    'portfolio.createProgram',
    ({ tx, actor, body }) => createProgram(tx, actor, body as ProgramInput),
    ({ tx, actor, body }) => authorizeProgram(tx, actor, body as ProgramInput),
  )
  routes.tenant('portfolio.program', ({ tx, actor, params }) => getProgram(tx, actor, params.id!))
  routes.tenant(
    'portfolio.editProgram',
    ({ tx, actor, params, body, version }) =>
      editProgram(tx, actor, params.id!, body as ProgramEdit, version),
    ({ tx, actor, params }) => getProgram(tx, actor, params.id!, 'edit'),
  )
  routes.tenant('portfolio.increments', ({ tx, actor, secret, query }) =>
    increments(tx, actor, secret, query as IncrementQuery),
  )
  routes.tenant(
    'portfolio.createIncrement',
    ({ tx, actor, body }) =>
      savePeriod(tx, actor, body as IncrementInput, (body as IncrementInput).program_id),
    ({ tx, actor, body }) =>
      authorizePeriod(tx, actor, body as IncrementInput, (body as IncrementInput).program_id),
  )
  routes.tenant('portfolio.increment', ({ tx, actor, params }) => getPeriod(tx, actor, params.id!))
  routes.tenant(
    'portfolio.editIncrement',
    ({ tx, actor, params, body, version }) =>
      savePeriod(tx, actor, body as PeriodInput, undefined, params.id!, version),
    ({ tx, actor, params, body }) => authorizePeriod(tx, actor, body as PeriodInput, undefined, params.id!),
  )
  routes.tenant(
    'portfolio.commit',
    ({ tx, actor, params, body, version }) =>
      answerCommitment(tx, actor, params.id!, body as TeamAnswer, version),
    ({ tx, actor, params, body }) => authorizeAnswer(tx, actor, params.id!, (body as TeamAnswer).team_id),
  )
  routes.tenant('portfolio.baselines', ({ tx, actor, secret, params, query }) =>
    baselineHistory(tx, actor, secret, params.id!, query as PageQuery),
  )
  routes.tenant('portfolio.answers', ({ tx, actor, secret, params, query }) =>
    answerHistory(tx, actor, secret, params.id!, query as PageQuery),
  )
}
