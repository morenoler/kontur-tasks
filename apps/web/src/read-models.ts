import type { Issue, IssueDetail, IssueRef, Person, ProjectUser, Status } from '../../../packages/contracts/src/types.js'
import type { Page } from './api.js'

export interface MembershipPreview {
  removed: ProjectUser[]
}

export interface BoardColumn extends Page<Issue> {
  id: string
  name: string
  name_en: string
  statuses: Status[]
  count: number
}

export interface Board {
  id: string
  favorite: boolean
  name: string
  version: number
  columns: BoardColumn[]
}

export interface SavedFilter {
  id: string
  favorite: boolean
  name: string
  jql: string
  columns: string[]
  version: number
}

export interface SearchRow extends IssueRef {
  version: number
  project?: string
  issue?: string
  type?: IssueDetail['type']
  status?: IssueDetail['status']
  statusCategory?: Status['category']
  assignee?: IssueDetail['assignee']
  reporter?: IssueDetail['reporter']
  priority?: IssueDetail['priority']
  resolution?: IssueDetail['resolution']
  parent?: IssueDetail['parent']
  due?: string | null
  created?: string
  updated?: string
}

export interface NotificationItem {
  id: string
  issue: IssueRef
  actor: Person
  kind: 'ASSIGNED' | 'MENTIONED' | 'WORKFLOW' | 'APPROVAL' | 'PARTICIPATING' | 'WATCHING'
  read: boolean
  created_at: string
  version: number
}

export interface ChangeSignal {
  type: string
  id?: string
  version?: number
}
