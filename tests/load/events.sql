insert into comments(tenant_id,issue_id,author_id,body,created_at,updated_at)
select tenant_id,id,creator_id,'Обсуждение поставки '||key||', сообщение '||n,
  created_at+n*interval '1 day',created_at+n*interval '1 day' from load_slice cross join generate_series(1,5) n;
insert into issue_changes(tenant_id,issue_id,actor_id,issue_version,occurred_at,kind,after_data)
select tenant_id,id,creator_id,n,
  case when n=10 then updated_at else created_at+(n-1)*interval '1 day' end,
  case when n=1 then 'issue.created' else 'issue.updated' end,
  jsonb_build_object('flagged',n%2=1)
from load_slice cross join generate_series(1,10) n;
create temp table load_events as
select h.id,h.tenant_id,h.issue_id,h.issue_version,h.kind,h.actor_id,h.occurred_at
from issue_changes h join load_slice s on s.id=h.issue_id;
insert into outbox_events(id,tenant_id,aggregate_type,aggregate_id,aggregate_version,event_type,actor_id,correlation_id,occurred_at)
select h.id,h.tenant_id,'issue',h.issue_id,h.issue_version,h.kind,h.actor_id,gen_random_uuid(),h.occurred_at
from load_events h;
create temp table load_position as select t.id,(select max(position) from event_journal j where j.tenant_id=t.id) as last from tenants t;
insert into event_journal(tenant_id,event_id,position,aggregate_type,aggregate_id,aggregate_version,event_seq,event_type,occurred_at,projected_at)
select e.tenant_id,e.id,coalesce(prev.last,0)+row_number() over(partition by e.tenant_id order by e.occurred_at,e.id),
    'issue',e.issue_id,e.issue_version,1,e.kind,e.occurred_at,e.occurred_at
from load_events e left join load_position prev on prev.id=e.tenant_id;
insert into deliveries(tenant_id,event_id,consumer,state,attempt,created_at,updated_at)
select tenant_id,id,'journal','SUCCEEDED',1,occurred_at,occurred_at from load_events;
insert into processed_events(tenant_id,event_id,consumer,processed_at)
select tenant_id,id,'journal',occurred_at from load_events;
drop table load_position;
drop table load_events;
drop table load_slice;
