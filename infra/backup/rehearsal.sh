# Only for the unprivileged, networkless, disposable recovery service.
# All writes land in a private tmpfs. No original data directory is mounted.
set -eu
umask 077
test "$(id -un)" = postgres
test ! -e /restore/check
mkdir -m 700 /restore/check
export PGHOST=/restore/check
export PGDATA=$PGHOST/data
export PGUSER=postgres
export PGDATABASE=kontur_release_test

pg_verifybackup --exit-on-error /rehearsal/base >/dev/null
cp -R /rehearsal/base "$PGDATA"
chmod 700 "$PGDATA"
cat >>"$PGDATA/postgresql.auto.conf" <<'SETTINGS'

listen_addresses = ''
unix_socket_directories = '/restore/check'
archive_mode = off
hot_standby = off
restore_command = 'cp /rehearsal/%f %p'
recovery_target_name = 'kontur_before_incident'
recovery_target_timeline = 'current'
recovery_target_action = 'promote'
SETTINGS
touch "$PGDATA/recovery.signal"
trap 'pg_ctl -s -m fast -w -t 15 stop >/dev/null 2>&1 || true' EXIT
if ! pg_ctl -s -w -t 60 -l "$PGHOST/start.log" start; then
  grep -E 'FATAL:|PANIC:' "$PGHOST/start.log" >&2 || true
  exit 1
fi
# Do not accept a server which happened to start without replaying to the marker.
grep -q 'recovery stopping at restore point "kontur_before_incident"' "$PGHOST/start.log"
psql -XqAtw -v ON_ERROR_STOP=1 <<'QUARANTINE'
REVOKE CONNECT ON DATABASE kontur_release_test FROM PUBLIC, kontur_app;
DO $body$
BEGIN
  IF pg_is_in_recovery() OR current_setting('listen_addresses') <> ''
      OR current_setting('archive_mode') <> 'off'
      OR has_database_privilege('kontur_app', current_database(), 'CONNECT') THEN
    RAISE EXCEPTION 'Recovery quarantine failed';
  END IF;
END
$body$;
QUARANTINE
# The runner appends the same read-only reconciliation SQL used on the source.
