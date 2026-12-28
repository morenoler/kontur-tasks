import type { IssueDetail, IssueRef, Person, ProjectUser, Status } from '../../../packages/contracts/src/types.js'
import type { BoardView } from '../../../packages/contracts/src/boards.js'

export interface MembershipPreview {
  removed: ProjectUser[]
}

export type Board = BoardView
export type BoardColumn = Board['columns'][number]
export type BoardCard = BoardColumn['data'][number]

export interface SavedFilter {
  owner_id: string
  role: 'OWNER' | 'EDIT' | 'VIEW'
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
  points?: number | null
  labels?: string[]
  component?: string[]
  fixVersion?: string[]
  sprint?: string[]
  parent?: IssueDetail['parent']
  due?: string | null
  created?: string
  updated?: string
}

export interface NotificationItem {
  message?: string
  incident?: { project_key: string; service_id: string; incident_id: string }
  change?: { project_key: string; service_id: string; change_id: string }
  id: string
  issue: IssueRef
  actor: Person
  kind: 'ASSIGNED' | 'MENTIONED' | 'WORKFLOW' | 'APPROVAL' | 'PARTICIPATING' | 'WATCHING' | 'INCIDENT'
  read: boolean
  created_at: string
  version: number
}

export interface ChangeSignal {
  type: string
  id?: string
  version?: number
}
