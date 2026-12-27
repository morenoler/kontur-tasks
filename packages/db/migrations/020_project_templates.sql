-- Preserve existing projects and boards. Only a member of the correct project
-- and tenant can be set as the default audience via a security level.
ALTER TABLE public.projects
  ADD COLUMN default_security_level_id uuid,
  ADD FOREIGN KEY (tenant_id,id,default_security_level_id)
    REFERENCES public.security_levels(tenant_id,project_id,id);
ALTER TABLE public.boards
  DROP CONSTRAINT boards_kind_check,
  ADD CONSTRAINT boards_kind_check CHECK (kind IN ('BASIC','SCRUM','KANBAN'));
CREATE INDEX projects_by_scheme ON public.projects (tenant_id,scheme_id,id);
CREATE INDEX schemes_by_mode ON public.schemes (tenant_id,management_mode,name,id) WHERE active;
