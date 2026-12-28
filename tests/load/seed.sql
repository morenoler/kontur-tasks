-- Only run by tests/load/seed.ts in a new, disposable test database.
-- The existing project, workflow and permission schemes come from provisionProject.
create temp table load_people as
select gen_random_uuid() id, n, (select tenant_id from load_projects where pos=n%2) tenant_id
from generate_series(0, (select count(*)::int from load_projects)*10-7) n;

insert into users(id,email,name,password_hash,email_verified_at)
select p.id,'load'||n||'@example.invalid','Участник '||n,u.password_hash,now()
from load_people p cross join lateral (select password_hash from users where email='anna@north.test') u;

insert into memberships(tenant_id,user_id) select tenant_id,id from load_people;
-- Both the portfolio board and the report sprint are shared within the organisation.
-- Other projects have a rotating team and cannot be read by every session.
insert into project_members(tenant_id,project_id,user_id,role)
select p.tenant_id,p.id,u.id,'member' from load_projects p join load_people u using(tenant_id)
where p.pos<4 or (p.pos/2+u.n/2)%20=0;

insert into security_levels(tenant_id,project_id,name)
select tenant_id,id,'Закрытая группа' from load_projects;
insert into security_level_members(tenant_id,level_id,role)
select tenant_id,id,'project_admin' from security_levels;

-- Use the same status and type bindings as interactive creation, and preserve the
-- deferred issue-key constraint. Bulk seeding never disables triggers or RLS.
begin;
insert into issues(tenant_id,project_id,key,version,summary,description,type_id,workflow_version_id,
    status_id,priority_id,points,creator_id,reporter_id,security_level_id,start_date,due_date,created_at,updated_at)
select p.tenant_id,p.id,p.key||'-'||n,10,
    (array['Поставка','Согласование','Проектирование','Замена','Выпуск'])[1+n%5]||' · '||p.key||' '||n,
    'Проверка поставки и согласование документов, заявка '||n,
    current_type.type_id,current_type.workflow_version_id,
    case when n%3=0 then active.id else current_type.initial_status_id end,
    priority.id,1+n%8,p.owner_id,p.owner_id,
    case when n%10=0 then level.id end,
    current_date-7,current_date+(n%30-5),now()-interval '10 days',now()-(n%240)*interval '1 minute'
from load_projects p
join lateral (
    select b.type_id,b.workflow_version_id,w.initial_status_id
    from scheme_bindings b join issue_types t on t.id=b.type_id join workflow_versions w on w.id=b.workflow_version_id
    where b.project_id=p.id and t.code='TASK'
) current_type on true
join security_levels level on level.project_id=p.id
join priorities priority on priority.tenant_id=p.tenant_id and priority.code='NORMAL'
join statuses active on active.tenant_id=p.tenant_id and active.code='DOING'
cross join lateral generate_series(1,p.total) n;
insert into issue_keys(tenant_id,issue_id,key) select tenant_id,id,key from issues;
update projects x set next_number=p.total+1 from load_projects p where x.id=p.id;
insert into board_ranks(tenant_id,board_id,issue_id,rank_value)
select i.tenant_id,p.board,i.id,split_part(i.key,'-',2)::bigint*1024 from issues i join load_projects p on p.id=i.project_id;
commit;

insert into sprints(tenant_id,board_id,name,state,starts_at,ends_at,started_at,estimate_unit)
select tenant_id,board,'Итерация 1','ACTIVE',now()-interval '1 day',now()+interval '13 days',now()-interval '1 day','POINTS'
from load_projects where pos in (2,3);
insert into sprint_memberships(tenant_id,sprint_id,issue_id,joined_at)
select s.tenant_id,s.id,part.id,s.started_at from sprints s join load_projects p on p.board=s.board_id
cross join lateral (select id from issues where project_id=p.id and security_level_id is null order by key limit 500) part;
insert into sprint_events(tenant_id,sprint_id,issue_id,event_type,occurred_at,after_data)
select m.tenant_id,m.sprint_id,i.id,'START',m.joined_at,public.sprint_measure(i,'POINTS')
from sprint_memberships m join issues i on i.id=m.issue_id;
