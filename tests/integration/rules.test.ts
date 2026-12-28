import {test,type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {apiFixture,smoke} from '../fixtures/api.js'
import {withTenant} from '../../packages/db/src/index.js'
import {seedIssues} from '../../packages/db/src/seed-issues.js'
import {smokeProjects as p} from '../../packages/db/src/seed-projects.js'
import type {RuleDraft,RuleDetail} from '../../packages/contracts/src/rules.js'
import type {IssueDetail} from '../../packages/contracts/src/types.js'

const project='/projects/'+p.north
const scope={kind:'PROJECT',project_id:p.north} as const
const payment='71000000-0000-4000-8000-000000000001'
const draft:RuleDraft={
  name:'Назначение дефекта оплаты',scope,actor_id:smoke.automation,trigger:{event:'issue.created'},
  nodes:[
   {id:'a',kind:'condition',jql:'type = Bug AND component = Payment AND assignee IS EMPTY',yes:'b',no:null},
   {id:'b',kind:'assign',user_id:smoke.ivan,next:'c'},
   {id:'c',kind:'comment',visibility:'SHARED',body:'Назначен ответственный по {{issue.key}}',next:null}
  ]
}
const post=(body:unknown,version?:number)=>({method:'POST' as const,key:randomUUID(),body,version})
const patch=(body:unknown,version=1)=>({...post(body,version),method:'PATCH' as const})
const path=(id:string)=>'/rules/'+id
async function setup(t:TestContext){
  const f=await apiFixture(t)
  await seedIssues(f.db,f.config)
  const anna=await f.login()
  const create=async(other:Record<string,unknown>={})=>{
    const action=post({type_id:p.bug,summary:'Чек за покупку',component_ids:[payment],...other})
    const res=await anna.send(project+'/issues',action)
    assert.equal(res.statusCode,201,res.body)
    return {action,issue:res.json<IssueDetail>()}
  }
  const rule=async(input:RuleDraft=draft)=>{
    const action=post(input)
    const response=await anna.send('/rules',action)
    assert.equal(response.statusCode,201,response.body)
    const result=response.json<RuleDetail>()
    assert.equal(result.state,'DRAFT')
    assert.equal(result.owner_id,smoke.anna)
    assert.equal(response.headers.etag,'"1"')
    assert.ok(response.headers.location?.endsWith(path(result.id)))
    assert.deepEqual((await anna.send('/rules',action)).json(),result)
    return result
  }
  const publish=async(input:RuleDraft=draft)=>{
    const created=await rule(input)
    const response=await anna.send(path(created.id)+'/publish',post({},created.version))
    assert.equal(response.statusCode,200,response.body)
    const result=response.json<RuleDetail>()
    assert.equal(result.state,'ENABLED')
    return result
  }
  return {...f,anna,create,rule,publish}
}

test('X1-01 X1-03 X1-05 A3-03: immutable scoped revisions, version conflicts, preview rollback, access and tenant isolation',async t=>{
 const {db,config,anna,login,rule,create}=await setup(t)
 await seedIssues(db,config)
 const ivan=await login('ivan@north.test')
 const south=await login('owner@north.test');south.tenant=smoke.south
 const request='/rules?project_id='+p.north
 assert.equal((await ivan.send(request)).statusCode,403)
 assert.equal((await ivan.send('/rules',post(draft))).statusCode,403)
 assert.equal((await anna.send('/rules',post({...draft,scope:{kind:'PROJECT',project_id:p.south}}))).statusCode,404)
 const invalid=[
   {actor_id:smoke.pavel},
   {scope:{kind:'TENANT'}},
   {nodes:[{...draft.nodes[0],yes:'missing'}]},
   {nodes:[{...draft.nodes[1],user_id:smoke.pavel,next:null}]},
   {nodes:[{...draft.nodes[2],body:'{{issue.password}}'}]},
   {nodes:[{...draft.nodes[0],yes:null,jql:'not a query'}]},
   {nodes:[{id:'a',kind:'edit',field:'summary',value:1,next:null}]}
 ]
 for(const change of invalid){
   const response=await anna.send('/rules',post({...draft,...change}))
   assert.ok([403,404,422].includes(response.statusCode),response.body)
 }
 const {issue}=await create()
 const created=await rule()
 const url=path(created.id)
 assert.equal(created.service_actor,true)
 assert.equal(created.actor_id,smoke.automation)
 assert.deepEqual((await anna.send(url)).json(),created)
 assert.deepEqual((await anna.send(request)).json().data,[created])
 assert.equal((await ivan.send(url)).statusCode,404)
 assert.equal((await south.send(url)).statusCode,404)
 assert.equal((await anna.send(url+'/runs',post({issue_id:issue.id}))).statusCode,409)
 const preview=await anna.send(url+'/simulate',{method:'POST',noKey:true,body:{issue_id:issue.id}})
 assert.equal(preview.statusCode,200,preview.body)
 assert.deepEqual(preview.json().steps.map((s:{detail:string})=>s.detail),['MATCH','ASSIGN','ADD_COMMENT'])
 assert.equal((await anna.send('/issues/'+issue.id)).json().assignee_id,null)
 assert.equal((await anna.send('/issues/'+issue.id+'/comments')).json().data.length,0)
 const edit=patch({name:'Другая редакция'})
 const changed=await anna.send(url,edit)
 assert.equal(changed.statusCode,200,changed.body)
 assert.equal(changed.json().revision,2)
 assert.equal((await anna.send(url,patch({name:'Конкурент'}))).statusCode,412)
 assert.deepEqual((await anna.send(url,edit)).json(),changed.json())
 assert.equal((await anna.send(url+'/publish',post({},1))).statusCode,412)
 assert.equal((await anna.send(url+'/publish',post({},2))).statusCode,200)
 const one=await create()
 const log=await anna.send(url+'/runs')
 assert.equal(log.statusCode,200,log.body)
 assert.equal(log.json().data[0].issue_id,one.issue.id)
 assert.equal((await anna.send(url+'/disable',post({},3))).json().state,'DISABLED')
 await create()
 assert.equal((await anna.send(url+'/runs')).json().data.length,1)
 await withTenant(db,smoke.north,async tx=>{
   const revisions=await tx.selectFrom('rule_versions').selectAll().orderBy('revision').execute()
   assert.deepEqual(revisions.map(row=>row.definition.name),[draft.name,'Другая редакция'])
 })
 await withTenant(db,smoke.south,async tx=>assert.deepEqual(await tx.selectFrom('rule_runs').selectAll().execute(),[]))
})
