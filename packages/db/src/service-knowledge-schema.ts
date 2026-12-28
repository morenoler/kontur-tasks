import type { Generated, ColumnType, Selectable } from 'kysely'
import type { DB } from './index.js'
import type { NewArticle } from '../../contracts/src/service-knowledge.js'
type Entity = {
  id: Generated<string>
  tenant_id: string
  version: ColumnType<string, string | number | undefined, string | number>
  created_at: Generated<Date>
  updated_at: Generated<Date>
  brand_id: string
}
type Activity = Entity & { revision_id: string; user_id: string; request_id: string | null }
declare module './index.js' {
  interface DB {
    knowledge_articles: Entity & NewArticle & { project_id: string; published_revision_id: string | null }
    article_revisions: Entity &
      Omit<NewArticle, 'portal_id' | 'state'> & { article_id: string; article_version: string }
    article_shares: Entity & { request_id: string; article_id: string; issue_id: string; comment_id: string }
    article_opens: Activity
    article_ratings: Activity & { helpful: boolean }
    request_ratings: Entity & { request_id: string; user_id: string; score: number; comment: string }
  }
}
export type ArticleRow = Selectable<DB['knowledge_articles']>
