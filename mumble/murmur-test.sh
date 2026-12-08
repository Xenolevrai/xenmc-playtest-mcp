#!/usr/bin/env bash
# Murmur de TEST, séparé du Murmur de prod : son propre ini, sa base, son certificat, son secret ICE,
# ses ports (64800, ICE 6503 en local). Lancé au premier plan par le MCP (mumble_start), arrêté par mumble_stop.
# Usage : murmur-test.sh [dossier]   (défaut ~/xen-tester-murmur)
set -euo pipefail
D="${1:-$HOME/xen-tester-murmur}"
PORT="${MURMUR_TEST_PORT:-64800}"
ICE_PORT="${MURMUR_TEST_ICE_PORT:-6503}"
mkdir -p "$D"
cd "$D"
if [ "${2:-}" = "stop" ]; then pkill -f "mumble-server -ini $D/test.ini" || true; exit 0; fi
# Un Murmur de test resté d'une session précédente (tuer wsl.exe ne tue pas le processus Linux) ; jamais celui de prod.
pkill -f "mumble-server -ini $D/test.ini" && sleep 1 || true
[ -s secret ] || (umask 077 && openssl rand -hex 24 > secret)
[ -s cert.pem ] || openssl req -x509 -newkey rsa:2048 -nodes -keyout key.pem -out cert.pem -days 3650 -subj "/CN=xen-tester-murmur" 2>/dev/null
SECRET="$(cat secret)"
# Garde-fou : jamais les ports du Murmur de prod.
if [ "$ICE_PORT" = "6502" ] || [ "$PORT" = "64738" ]; then echo "ERREUR : ports de prod refusés" >&2; exit 1; fi
cat > test.ini <<EOF
database=$D/test.sqlite
ice="tcp -h 127.0.0.1 -p $ICE_PORT"
icesecretread=$SECRET
icesecretwrite=$SECRET
host=127.0.0.1
port=$PORT
users=100
autobanAttempts=0
sslCert=$D/cert.pem
sslKey=$D/key.pem
logfile=$D/murmur.log
pidfile=$D/murmur.pid
[Ice]
Ice.Warn.UnknownProperties=1
Ice.MessageSizeMax=65536
EOF
echo "SECRET=$SECRET"
echo "FINGERPRINT=$(openssl x509 -in cert.pem -noout -fingerprint -sha256 | cut -d= -f2 | tr -d ':' | tr 'A-F' 'a-f')"
echo "READY"
exec mumble-server -ini "$D/test.ini" -fg
