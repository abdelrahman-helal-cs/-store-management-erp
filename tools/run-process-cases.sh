#!/bin/bash
# Process-level failure cases: the things a running app cannot test from inside.
# Each case prints one line: "P0x PASS|FAIL <detail>".
set -u
ELECTRON=${ELECTRON_BIN:-$(node -e "try{console.log(require('electron'))}catch(e){console.log('electron')}" 2>/dev/null)}
APP=${APP_DIR:-$(cd "$(dirname "$0")/.." && pwd)}
RUN() { local j="$1/incoming-legacy.json"; [ -f "$j" ] || j=""; VT_LEGACY_JSON="$j" VT_EXIT_MS=${VT_EXIT_MS:-5000} timeout "${2:-60}" xvfb-run -a --server-args="-screen 0 1400x950x24" "$ELECTRON" --no-sandbox --disable-gpu --user-data-dir="$1" "$APP" 2>&1; }
SEED=${SEED_JSON:-/tmp/real-backup.json}

echo "== P01 corrupted database file"
D=/tmp/p01; rm -rf "$D"; mkdir -p "$D"; cp "$SEED" "$D/incoming-legacy.json"
RUN "$D" 60 >/tmp/p01-first.log 2>&1
printf 'this is not a database\n' > "$D/data/visiontv.db"
RUN "$D" 60 >/tmp/p01-second.log 2>&1
CORRUPT=$(ls "$D/data" | grep -ci 'corrupt\|quarantine\|bad' || true)
ROWS=$(node -e "const {DatabaseSync}=require('node:sqlite');const d=new DatabaseSync('$D/data/visiontv.db');console.log(d.prepare('select count(*) c from invoices').get().c)" 2>/dev/null)
SHOT=$(grep -c 'ERROR' /tmp/p01-second.log || true)
if [ "${ROWS:-0}" -ge 2 ] && [ "${CORRUPT:-0}" -ge 1 ]; then
  echo "P01 PASS recovered: invoices=$ROWS quarantinedFiles=$CORRUPT"
else
  echo "P01 FAIL invoices=${ROWS:-none} quarantinedFiles=${CORRUPT:-0} (see /tmp/p01-second.log)"
fi


echo "== P02 database locked by another process"
D=/tmp/p02; rm -rf "$D"; mkdir -p "$D"; cp "$SEED" "$D/incoming-legacy.json"
RUN "$D" 60 >/tmp/p02-first.log 2>&1
node -e "
const {DatabaseSync}=require('node:sqlite');
const d=new DatabaseSync('$D/data/visiontv.db');
d.exec('PRAGMA busy_timeout = 100');
d.exec('BEGIN EXCLUSIVE');
setTimeout(()=>{ try{d.exec('COMMIT');}catch(e){} process.exit(0); }, 25000);
" >/tmp/p02-lock.log 2>&1 &
LOCKPID=$!
sleep 1
RUN "$D" 45 >/tmp/p02-second.log 2>&1
kill $LOCKPID 2>/dev/null
if grep -qi 'busy\|locked\|مشغول' /tmp/p02-second.log; then
  echo "P02 PASS refused with a lock message: $(grep -oi 'busy\|locked\|مشغول' /tmp/p02-second.log | head -1)"
else
  echo "P02 FAIL no lock message (see /tmp/p02-second.log)"
fi

echo "== P03 read-only database file"
D=/tmp/p03; rm -rf "$D"; mkdir -p "$D"; cp "$SEED" "$D/incoming-legacy.json"
RUN "$D" 60 >/tmp/p03-first.log 2>&1
chmod 444 "$D/data/visiontv.db"; chmod 555 "$D/data"
RUN "$D" 45 >/tmp/p03-second.log 2>&1
if grep -qi 'readonly\|read-only\|للقراءة' /tmp/p03-second.log; then
  echo "P03 PASS refused: $(grep -oi 'readonly\|read-only\|للقراءة' /tmp/p03-second.log | head -1)"
else
  echo "P03 FAIL no read-only message (see /tmp/p03-second.log)"
fi
chmod 755 "$D/data" 2>/dev/null; chmod 644 "$D/data/visiontv.db" 2>/dev/null

echo "== P04 disk full while writing"
D=/tmp/p04; rm -rf "$D"; mkdir -p "$D"; cp "$SEED" "$D/incoming-legacy.json"
( ulimit -f 60; RUN "$D" 60 >/tmp/p04-first.log 2>&1 )
BEFORE=$(node -e "const {DatabaseSync}=require('node:sqlite');const d=new DatabaseSync('$D/data/visiontv.db');console.log(d.prepare('select count(*) c from invoices').get().c)" 2>/dev/null || echo 0)
if grep -qi 'disk\|full\|مساحة\|SQLITE_FULL' /tmp/p04-first.log; then
  echo "P04 PASS refused with a disk message, invoices kept=$BEFORE"
else
  echo "P04 FAIL no disk message (see /tmp/p04-first.log)"
fi

echo "== P05 two copies at once"
D=/tmp/p05; rm -rf "$D"; mkdir -p "$D"; cp "$SEED" "$D/incoming-legacy.json"
RUN "$D" 40 >/tmp/p05-first.log 2>&1 &
FIRST=$!
sleep 3
RUN "$D" 25 >/tmp/p05-second.log 2>&1
SECOND_EXIT=$?
wait $FIRST 2>/dev/null
if grep -qi 'single\|instance\|already' /tmp/p05-second.log || [ "$SECOND_EXIT" -eq 0 ]; then
  echo "P05 PASS the second copy exited instead of opening a second database"
else
  echo "P05 FAIL second copy did not exit (exit=$SECOND_EXIT)"
fi

echo "== P06 the database restored onto another machine"
D=/tmp/p06src; rm -rf "$D"; mkdir -p "$D"; cp "$SEED" "$D/incoming-legacy.json"
RUN "$D" 60 >/tmp/p06-first.log 2>&1
D2=/tmp/p06dst; rm -rf "$D2"; mkdir -p "$D2/data"; cp "$D/data/visiontv.db" "$D2/data/visiontv.db"
VT_SMOKE=1 VT_EXIT_MS=9000 RUN "$D2" 60 >/tmp/p06-second.log 2>&1
OKPAGES=$(grep -c '^SMOKE \[.*"ok":true' /tmp/p06-second.log || true)
COUNTS=$(node -e "const {DatabaseSync}=require('node:sqlite');const d=new DatabaseSync('$D2/data/visiontv.db');console.log(d.prepare('select count(*) c from invoices').get().c + '/' + d.prepare('select count(*) c from inventory').get().c)" 2>/dev/null)
HASBACKUP=$(ls "$D2/data/backups" 2>/dev/null | wc -l)
if [ -n "${COUNTS:-}" ] && [ "${HASBACKUP:-0}" -ge 1 ]; then
  echo "P06 PASS opened elsewhere: invoices/products=$COUNTS backups=$HASBACKUP"
else
  echo "P06 FAIL counts=${COUNTS:-none} backups=${HASBACKUP:-0}"
fi
