/**
 * Supabase third-party auth with Herewide: the SQL that pins a Supabase project to ONE Herewide client.
 *
 * Why it is required: a single Herewide issuer serves every site. A client registered with the `actfor_supabase`
 * scope receives ID tokens with `role: "authenticated"`, so a Supabase project that trusts the Herewide issuer would
 * otherwise accept a token issued to ANY Herewide client. The SQL below makes the project fail closed:
 *
 *   1. `actfor.token_is_mine()` is true only for tokens from this issuer AND for this client (`aud`), or (optionally)
 *      for the project's own Supabase Auth tokens.
 *   2. Every table in the chosen schemas gets row-level security switched on and a RESTRICTIVE policy for the
 *      `authenticated` role requiring `actfor.token_is_mine()`. Restrictive policies are combined with AND, so no
 *      other policy can let a foreign token through. Tables with RLS but no permissive policy stay closed.
 *   3. An event trigger does the same for every table created later in those schemas.
 *   4. A self-check query lists every table that is not protected, and every object in any non-system schema that the
 *      `authenticated` role can use to reach data WITHOUT passing through row-level security: views that run with
 *      their owner's rights (the default), materialised views, foreign tables and SECURITY DEFINER functions. Those
 *      cannot carry a policy; fix each one (a view: `with (security_invoker = true)`; otherwise revoke the grant to
 *      `authenticated`, or check `actfor.token_is_mine()` inside the function). An empty result means the project is pinned.
 *
 * Not yet run against a real Supabase project (no hosted HTTPS issuer exists yet). Event triggers need a role
 * allowed to create them (the `postgres` role in Supabase's SQL editor at the time of writing): check the result
 * of the self-check rather than assuming.
 */

export interface SupabaseAudienceOptions {
  /** The Herewide issuer, exactly as in the discovery document (https, or http on localhost for testing). */
  issuer: string;
  /** Your Herewide client id: the only audience the project will accept. */
  clientId: string;
  /** Schemas to protect. Default: ['public']. */
  schemas?: string[];
  /** Also accept tokens from this project's own Supabase Auth (its issuer, e.g. https://<ref>.supabase.co/auth/v1). */
  supabaseAuthIssuer?: string;
}

export class SupabaseConfigError extends Error {}

const CLIENT_ID = /^[A-Za-z0-9._:-]{3,128}$/;
const SCHEMA = /^[a-z_][a-z0-9_]{0,62}$/;

function checkIssuer(value: string, what: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new SupabaseConfigError(`${what} is not a URL.`);
  }
  const local = url.hostname === 'localhost' || url.hostname.endsWith('.localhost') || url.hostname === '127.0.0.1';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) throw new SupabaseConfigError(`${what} must use https.`);
  if (url.search || url.hash || url.username || url.password) throw new SupabaseConfigError(`${what} must be a plain issuer URL.`);
  const text = value.replace(/\/$/, '');
  if (/['\\\s]/.test(text)) throw new SupabaseConfigError(`${what} contains characters that are not allowed.`);
  return text;
}

/** Schemas Supabase itself manages (and Herewide's own). The self-check does not report objects in them. */
const SUPABASE_SYSTEM_SCHEMAS = [
  'pg_catalog', 'information_schema', 'auth', 'storage', 'realtime', '_realtime', 'extensions', 'graphql', 'graphql_public',
  'vault', 'pgsodium', 'pgsodium_masks', 'supabase_functions', 'supabase_migrations', 'net', 'cron', 'pgbouncer', '_analytics', 'pgtle', 'actfor',
];

/** Validates the options. Throws SupabaseConfigError with a plain message on anything unsafe or missing. */
export function checkSupabaseAudienceOptions(options: SupabaseAudienceOptions): Required<Omit<SupabaseAudienceOptions, 'supabaseAuthIssuer'>> & { supabaseAuthIssuer?: string } {
  const issuer = checkIssuer(options.issuer ?? '', 'The Herewide issuer');
  if (!options.clientId || !CLIENT_ID.test(options.clientId)) throw new SupabaseConfigError('The client id is missing or not valid. Copy it from the Herewide developer portal.');
  const schemas = [...new Set(options.schemas?.length ? options.schemas : ['public'])];
  for (const s of schemas) if (!SCHEMA.test(s)) throw new SupabaseConfigError(`"${s}" is not a valid schema name.`);
  if (schemas.some((s) => ['auth', 'storage', 'realtime', 'extensions', 'pg_catalog', 'information_schema', 'actfor'].includes(s))) {
    throw new SupabaseConfigError('Only your own application schemas can be protected here, not Supabase system schemas.');
  }
  const supabaseAuthIssuer = options.supabaseAuthIssuer ? checkIssuer(options.supabaseAuthIssuer, 'The Supabase Auth issuer') : undefined;
  if (supabaseAuthIssuer && supabaseAuthIssuer === issuer) throw new SupabaseConfigError('The Supabase Auth issuer must differ from the Herewide issuer.');
  return { issuer, clientId: options.clientId, schemas, ...(supabaseAuthIssuer ? { supabaseAuthIssuer } : {}) };
}

/** The setup SQL, ready to paste into the Supabase SQL editor. Safe to run again (idempotent). */
export function supabaseAudienceSql(options: SupabaseAudienceOptions): string {
  const o = checkSupabaseAudienceOptions(options);
  const schemaList = o.schemas.map((s) => `'${s}'`).join(', ');
  const ownAuth = o.supabaseAuthIssuer ? `\n    or coalesce(auth.jwt() ->> 'iss', '') = '${o.supabaseAuthIssuer}'` : '';
  return `-- Herewide: pin this Supabase project to one Herewide client (fail closed).
-- Issuer: ${o.issuer}
-- Client: ${o.clientId}
-- Schemas: ${o.schemas.join(', ')}
-- Generated by Herewide. Safe to run again. Run the self-check at the end: it must return no rows.

create schema if not exists actfor;
revoke all on schema actfor from public;
grant usage on schema actfor to authenticated, anon;

create or replace function actfor.token_is_mine() returns boolean
language sql stable security invoker set search_path = ''
as $$
  select (coalesce(auth.jwt() ->> 'iss', '') = '${o.issuer}'
          and coalesce(auth.jwt() ->> 'aud', '') = '${o.clientId}')${ownAuth}
$$;
revoke all on function actfor.token_is_mine() from public;
grant execute on function actfor.token_is_mine() to authenticated, anon;

create or replace function actfor.protect_table(p_schema text, p_table text) returns void
language plpgsql security invoker set search_path = ''
as $$
begin
  execute format('alter table %I.%I enable row level security', p_schema, p_table);
  execute format('drop policy if exists actfor_only_my_client on %I.%I', p_schema, p_table);
  execute format('create policy actfor_only_my_client on %I.%I as restrictive for all to authenticated using (actfor.token_is_mine()) with check (actfor.token_is_mine())', p_schema, p_table);
end
$$;
revoke all on function actfor.protect_table(text, text) from public;

-- Every existing table in the chosen schemas.
do $$
declare t record;
begin
  for t in select n.nspname as s, c.relname as r from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where c.relkind in ('r', 'p') and n.nspname in (${schemaList}) loop
    perform actfor.protect_table(t.s, t.r);
  end loop;
end
$$;

-- Every table created later in those schemas.
create or replace function actfor.protect_new_tables() returns event_trigger
language plpgsql security invoker set search_path = ''
as $$
declare obj record;
begin
  for obj in select * from pg_event_trigger_ddl_commands() where command_tag in ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO') loop
    if obj.schema_name in (${schemaList}) and obj.object_type = 'table' then
      -- The name from the catalogue: object_identity is quoted ("Mixed.Case") and cannot be split safely.
      perform actfor.protect_table(obj.schema_name, (select c.relname from pg_catalog.pg_class c where c.oid = obj.objid));
    end if;
  end loop;
end
$$;
drop event trigger if exists actfor_protect_new_tables;
create event trigger actfor_protect_new_tables on ddl_command_end
  when tag in ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO') execute function actfor.protect_new_tables();

${supabaseSelfCheckSql(options)}`;
}

/**
 * Lists every table in the chosen schemas that is NOT protected, and every view, materialised view, foreign table and
 * SECURITY DEFINER function in any schema `authenticated` can reach (not only the protected ones) that it can use without
 * passing through row-level security, and every table outside the protected schemas that it can use.
 * An empty result means the project is pinned.
 */
export function supabaseSelfCheckSql(options: SupabaseAudienceOptions): string {
  const o = checkSupabaseAudienceOptions(options);
  const schemaList = o.schemas.map((s) => `'${s}'`).join(', ');
  // Objects the authenticated role can reach in ANY schema of the project are checked, not only those in the protected
  // schemas: an exposed `api` schema of views or functions, or a partition or inherited child kept in another schema,
  // reaches the same data (re-review RR-1). Supabase's own schemas are left out.
  const reachable = `(n.nspname not in (${SUPABASE_SYSTEM_SCHEMAS.map((s) => `'${s}'`).join(', ')}) and n.nspname !~ '^pg_'
        and has_schema_privilege('authenticated', n.oid, 'USAGE'))`;
  return `-- Self-check: every row returned is a table, view or function that would let tokens from other Herewide clients through. Expect no rows.
select n.nspname as schema, c.relname as table_name,
       case when n.nspname not in (${schemaList}) then 'table outside the protected schemas is open to authenticated: add its schema to the protected schemas or revoke it from authenticated'
            when not c.relrowsecurity then 'row-level security is off'
            else 'restrictive Herewide policy missing' end as problem
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
 where c.relkind in ('r', 'p')
   and (n.nspname in (${schemaList})
        or (${reachable} and has_table_privilege('authenticated', c.oid, 'SELECT, INSERT, UPDATE, DELETE')))
   and (n.nspname not in (${schemaList})
        or not c.relrowsecurity
        or not exists (select 1 from pg_policies p
                        where p.schemaname = n.nspname and p.tablename = c.relname
                          and p.policyname = 'actfor_only_my_client' and p.permissive = 'RESTRICTIVE'))
union all
-- Views, materialised views and foreign tables cannot carry the restrictive policy. A view that runs with its owner's
-- rights (the default) reads the tables beneath it without row-level security, so a token for ANY Herewide client gets through.
select n.nspname, c.relname,
       case c.relkind when 'v' then 'view runs with its owner''s rights: recreate it with (security_invoker = true) or revoke it from authenticated'
                      when 'm' then 'materialised view is not covered by row-level security: revoke it from authenticated'
                      else 'foreign table is not covered by row-level security: revoke it from authenticated' end
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
 where c.relkind in ('v', 'm', 'f') and (n.nspname in (${schemaList}) or ${reachable})
   and has_table_privilege('authenticated', c.oid, 'SELECT, INSERT, UPDATE, DELETE')
   and not (c.relkind = 'v' and exists (select 1 from unnest(coalesce(c.reloptions, '{}')) o
                                         where lower(o) in ('security_invoker=true', 'security_invoker=on', 'security_invoker=yes', 'security_invoker=1')))
union all
-- A SECURITY DEFINER function runs as its owner, who is not subject to the restrictive policy.
select n.nspname, p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')',
       'security definer function callable by authenticated: check actfor.token_is_mine() inside it or revoke it from authenticated'
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where p.prosecdef and (n.nspname in (${schemaList}) or ${reachable})
   and has_function_privilege('authenticated', p.oid, 'EXECUTE')
union all
select 'actfor', 'event trigger', 'tables created later will not be protected'
 where not exists (select 1 from pg_event_trigger where evtname = 'actfor_protect_new_tables' and evtenabled <> 'D');`;
}
