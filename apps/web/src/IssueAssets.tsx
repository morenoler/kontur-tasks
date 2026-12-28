import { Link2, Unlink } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import type { IssueDetail } from '../../../packages/contracts/src/types.js'
import type { AssetSummary, IssueAssets as IssuePage } from '../../../packages/contracts/src/assets.js'
import { useProject } from './project-context'
import { useText } from './locale'
import { assetText } from './asset-text'
import { usePages, useSite, useInvalidate, useCommand } from './work-context'
import { AssetChoice, AssetStatus } from './AssetFields'
import { Problem, Dialog, Cancel, Submit, More, requireConfirmation } from './ui'
import './styles/service.css'
import './styles/assets.css'

function AssetLink({ row }: { row: AssetSummary }) {
  const { path } = useSite()
  const project = useProject(row.project_id)
  if (!project.isSuccess) return <span>{row.asset_key}</span>
  return (
    <Link
      className="svc-link"
      to={path('/p/' + project.data.key + '/assets?schema=' + row.schema_id + '&asset=' + row.id)}
    >
      {row.asset_key}
    </Link>
  )
}

type EditState = { version: number; row?: AssetSummary }
function Editor({
  path,
  edit,
  linked,
  close,
}: {
  path: string
  edit: EditState
  linked: string[]
  close: () => void
}) {
  const t = useText(assetText)
  const [selected, choose] = useState('')
  const refresh = useInvalidate()
  const save = useCommand(async () => {
    await refresh('/issues', '/assets')
    close()
  })
  const row = edit.row
  return (
    <Dialog
      size={row ? 'small' : 'regular'}
      title={t(row ? 'unlinkIssue' : 'linkIssue')}
      onClose={close}
      busy={save.isPending}
    >
      <form
        className="dialog-form svc-form"
        onKeyDown={requireConfirmation}
        onSubmit={(event) => {
          event.preventDefault()
          if (save.isPending) return
          if (row)
            save.mutate({ path: path + '/' + row.id, options: { method: 'DELETE', version: edit.version } })
          else if (selected && !linked.includes(selected))
            save.mutate({
              path,
              options: { method: 'POST', version: edit.version, body: { asset_id: selected } },
            })
        }}
      >
        {row ? (
          <strong>
            {row.asset_key} · {row.type_name}
          </strong>
        ) : (
          <>
            <p className="field-hint">{t('issueHint')}</p>
            <AssetChoice selected={selected} choose={choose} exclude={linked} />
          </>
        )}
        {save.isError && <Problem reason={save.error} />}
        <footer className="dialog-actions">
          <Cancel onClick={close} disabled={save.isPending} />
          <Submit busy={save.isPending} disabled={!row && !selected} danger={!!row}>
            {t(row ? 'detach' : 'link')}
          </Submit>
        </footer>
      </form>
    </Dialog>
  )
}

export default function IssueAssets({ issue }: { issue: IssueDetail }) {
  const t = useText(assetText)
  const [edit, setEdit] = useState<EditState>()
  const path = '/issues/' + issue.id + '/assets'
  const rows = usePages<AssetSummary>(path + '?limit=100')
  if (rows.isError) return <Problem reason={rows.error} retry={() => void rows.refetch()} />
  if (rows.isPending) return null
  const first = rows.data.pages[0] as IssuePage
  const can = first.can_manage && !issue.archived_at
  if (!rows.items.length && !can) return null
  return (
    <section className="svc-base svc-stack asset-issue" aria-label={t('assets')}>
      <div className="svc-between">
        <h3>{t('assets')}</h3>
        {can && (
          <button type="button" className="button" onClick={() => setEdit({ version: first.issue_version })}>
            <Link2 size={16} aria-hidden />
            {t('linkIssue')}
          </button>
        )}
      </div>
      {rows.items.map((row) => (
        <div key={row.id} className="svc-between">
          <div className="svc-line">
            <AssetLink row={row} />
            <span className="field-hint">{row.type_name}</span>
            <AssetStatus status={row.status} />
          </div>
          {can && (
            <button
              type="button"
              className="icon-button"
              aria-label={t('unlinkIssue') + ' · ' + row.asset_key}
              onClick={() => setEdit({ version: first.issue_version, row })}
            >
              <Unlink size={15} aria-hidden />
            </button>
          )}
        </div>
      ))}
      <More list={rows} />
      {edit && can && (
        <Editor
          path={path}
          edit={edit}
          linked={rows.items.map((row) => row.id)}
          close={() => setEdit(undefined)}
        />
      )}
    </section>
  )
}
