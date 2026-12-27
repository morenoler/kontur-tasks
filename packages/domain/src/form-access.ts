import { randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import type { FormInput, FormSchema } from '../../contracts/src/forms.js'
import { id } from '../../contracts/src/base.js'
import { getMembership, withTenant, type Db, type Tx } from '../../db/src/index.js'
import { activeContext, type Context } from './context.js'
import { runCommand } from './commands.js'
import { Problem } from './errors.js'
import { ensureCompatible, mapAnswers } from './form-questions.js'
import { createIssue, createServiceRequest, lockProject } from './issues.js'
import { formToken } from './forms.js'
import { permissionsFor } from './permissions.js'
import { digest, keyed, equal } from './session.js'

type Target = { tenant_id: string; form_id: string }
type Reader = { user_id?: string; trace_id: string; anonymous?: string }
type Submit = { key: string; body: FormInput }

// A rolling minute per form and source address. No raw address is retained.
// Commit before parsing the body, so rejected submissions also consume quota.
async function throttle(db: Db, target: Target, hash: string) {
  const retry = await withTenant(db, target.tenant_id, async (tx) => {
    const { tenant_id, form_id } = target
    await sql`delete from public.form_windows where id in(
     select id from public.form_windows where tenant_id=${tenant_id}::uuid
     and updated_at<clock_timestamp()-interval '1 hour' order by updated_at limit 16 for update skip locked
   )`.execute(tx)
    await tx
      .insertInto('form_windows')
      .values({ tenant_id, form_id, address_digest: hash })
      .onConflict((c) => c.columns(['tenant_id', 'form_id', 'address_digest']).doNothing())
      .execute()
    const window = await tx
      .selectFrom('form_windows')
      .select('id')
      .where('form_id', '=', form_id)
      .where('address_digest', '=', hash)
      .forUpdate()
      .executeTakeFirstOrThrow()
    const { rows } = await sql<{ wait: number }>`
    with clock as materialized (select clock_timestamp() as t),
    recent as (
     select w.id,clock.t,coalesce(l.public_form,10) as quota,
       array(select x from unnest(w.samples) x where x>clock.t-interval '60 seconds' order by x) as samples
     from public.form_windows w cross join clock left join public.rate_limits l on l.tenant_id=w.tenant_id
     where w.id=${window.id}::uuid
    ), allowed as (
     update public.form_windows w set samples=array_append(r.samples,r.t),updated_at=r.t,version=w.version+1
       from recent r where r.id=w.id and cardinality(r.samples)<r.quota
    )
    select case when cardinality(samples)<quota then 0 else
       greatest(1,ceil(extract(epoch from(samples[cardinality(samples)-quota+1]+interval '60 seconds'-t)))::int) end as wait
    from recent`.execute(tx)
    return rows[0]!.wait
  })
  if (retry) throw new Problem('RATE_LIMITED', [], retry)
}

async function readBinding(tx: Tx, target: Target, revision: string | null) {
  const row = await tx
    .selectFrom('forms as f')
    .innerJoin('form_revisions as r', 'r.id', 'f.current_revision_id')
    .innerJoin('projects as p', 'p.id', 'f.project_id')
    .innerJoin('memberships as m', 'm.user_id', 'f.service_id')
    .innerJoin('tenants as t', 't.id', 'f.tenant_id')
    .select([
      'f.project_id',
      'f.service_id',
      'r.schema',
      'r.id as revision_id',
      'm.id as membership_id',
      't.access_revision',
      't.timezone',
    ])
    .where('f.id', '=', target.form_id)
    .where('f.tenant_id', '=', target.tenant_id)
    .where('t.state', '=', 'ACTIVE')
    .where('p.archived_at', 'is', null)
    .where('m.state', '=', 'DISABLED')
    .forShare('f')
    .executeTakeFirst()
  if (!row || (row.schema.mode === 'PUBLIC' ? row.revision_id !== revision : revision !== null))
    throw new Problem('NOT_FOUND')
  return row
}

// A public capability exposes only schema and submit. It cannot be used to
// obtain a transaction, a general-purpose Context or a project membership.
export class FormAccess {
  private constructor(
    private readonly db: Db,
    private readonly target: Target,
    private readonly revision: string | null,
  ) {}
  static async open(db: Db, tenant: string, form: string, token: unknown, secret: string, ip?: string) {
    if (!id.safeParse(tenant).success || !id.safeParse(form).success) throw new Problem('NOT_FOUND')
    const target = { tenant_id: tenant.toLowerCase(), form_id: form.toLowerCase() }
    if (token === undefined) return new FormAccess(db, target, null)
    if (typeof token !== 'string' || !/^[\w-]{43}$/.test(token)) throw new Problem('NOT_FOUND')
    const result = await sql<{
      revision: string | null
    }>`select public.resolve_form_route(${tenant}::uuid,${form}::uuid,${digest(token)}) as revision`.execute(
      db,
    )
    const revision = result.rows[0]?.revision
    if (!revision || !equal(token, formToken(secret, target.tenant_id, target.form_id, revision)))
      throw new Problem('NOT_FOUND')
    if (ip)
      await throttle(
        db,
        target,
        digest(keyed(secret, 'form-address/' + target.tenant_id + '/' + target.form_id, ip)),
      )
    return new FormAccess(db, target, revision)
  }
  session(secret: string, cookie: string | undefined, create: boolean) {
    if (!this.revision) return
    const sign = (value: string) =>
      keyed(secret, 'form-session/' + this.target.tenant_id + '/' + this.target.form_id, value)
    const uuid = cookie?.slice(0, 36)
    if (uuid && id.safeParse(uuid).success && equal(cookie!, uuid + '.' + sign(uuid))) return cookie
    if (!create) throw new Problem('PRECONDITION_REQUIRED')
    const fresh = randomUUID()
    return fresh + '.' + sign(fresh)
  }
  async read(reader: Reader): Promise<FormSchema> {
    const result = await this.use(reader)
    if (!('questions' in result)) throw new Problem('INTERNAL_ERROR')
    return result
  }
  async submit(reader: Reader, command: Submit) {
    const result = await this.use(reader, command)
    if (!('receipt' in result)) throw new Problem('INTERNAL_ERROR')
    return result
  }
  private async use(reader: Reader, command?: Submit) {
    const { tenant_id, form_id } = this.target
    const { trace_id, user_id, anonymous } = reader
    const membership = user_id ? await getMembership(this.db, tenant_id, user_id) : null
    if (!this.revision && !membership) throw new Problem('NOT_FOUND')
    if (!user_id && !anonymous) throw new Problem('NOT_FOUND')
    return withTenant(this.db, tenant_id, async (tx) => {
      // Match the tenant → project → resource lock order used by the editor.
      const tenant = await tx
        .selectFrom('tenants')
        .select('id')
        .where('id', '=', tenant_id)
        .where('state', '=', 'ACTIVE')
        .forShare()
        .executeTakeFirst()
      if (!tenant) throw new Problem('NOT_FOUND')
      const member =
        membership && user_id
          ? await activeContext(tx, { tenant_id, user_id, trace_id }, membership.id)
          : null
      const project = await tx
        .selectFrom('forms')
        .select('project_id')
        .where('id', '=', form_id)
        .executeTakeFirst()
      if (!project) throw new Problem('NOT_FOUND')
      const p = await tx
        .selectFrom('projects')
        .select('id')
        .where('id', '=', project.project_id)
        .where('archived_at', 'is', null)
        .$call((q) => (command ? q.forUpdate() : q.forShare()))
        .executeTakeFirst()
      if (!p) throw new Problem('NOT_FOUND')
      const form = await readBinding(tx, this.target, this.revision)
      const { project_id, schema, revision_id, access_revision } = form
      const grant =
        member && member.role !== 'customer'
          ? await tx
              .selectFrom('project_access')
              .select(['role', 'allows', 'denies'])
              .where('project_id', '=', project_id)
              .where('user_id', '=', member.user_id)
              .executeTakeFirst()
          : undefined
      const creator = grant && permissionsFor(grant).includes('issue.create') ? member : null
      if (!creator && schema.mode === 'CREATORS') throw new Problem('NOT_FOUND')
      const actor: Context = creator ?? {
        tenant_id,
        trace_id,
        user_id: form.service_id,
        membership_id: form.membership_id,
        role: 'guest',
        locale: 'ru',
        timezone: form.timezone,
        access_revision,
      }
      const compatible = () => ensureCompatible(tx, actor, project_id, schema, !creator)
      if (!command) {
        await compatible()
        return { title: schema.title, revision_id, questions: schema.fields }
      }
      if (command.body.revision_id !== revision_id) throw new Problem('CONFLICT')
      const subject = user_id ? 'user/' + user_id : 'anonymous/' + digest(anonymous!)
      const result = await runCommand(
        tx,
        {
          tenant_id,
          access_revision,
          subject_id: 'form/' + form_id + '/' + subject,
          method: 'POST',
          path: '/forms/' + form_id + '/submissions',
          key: command.key,
          body: command.body,
        },
        async () => {
          await compatible()
          const request = mapAnswers(schema, command.body)
          let issue_id: string
          try {
            await lockProject(tx, actor, project_id, true)
            issue_id = creator
              ? (await createIssue(tx, actor, project_id, request)).id
              : await createServiceRequest(tx, actor, form_id, revision_id, request)
          } catch (error) {
            // A project configuration may change after publication. Never expose
            // internal field identifiers, workflow information or issue content.
            if (error instanceof Problem && error.status < 500) throw new Problem('CONFLICT')
            throw error
          }
          const receipt = await tx
            .insertInto('form_submissions')
            .values({ tenant_id, revision_id, issue_id, submitter_id: member?.user_id ?? null })
            .returning('receipt')
            .executeTakeFirstOrThrow()
          return { status: 200, body: receipt }
        },
      )
      return result.body!
    })
  }
}
