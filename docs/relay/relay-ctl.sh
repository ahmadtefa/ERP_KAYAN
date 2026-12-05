#!/usr/bin/env bash
# kayan-relay control — one customer at a time
#
#   relay-ctl add <name> [--port 3000] [--skip-dns]
#   relay-ctl show <name>          print the tunnel file and the Windows command
#   relay-ctl test <name>          which port the customer's KAYAN server answers on
#   relay-ctl setport <name> <p>   make port <p> the first one tried
#   relay-ctl revoke <name>        cut the customer off now and remove the site
#   relay-ctl list                 every customer, address, certificate state
#   relay-ctl status               tunnel peers as the kernel sees them
#   relay-ctl health [--minutes 10]  exits non-zero when a tunnel is silent or a
#                                  certificate is close to expiring (use from cron)
#
# Reads /etc/kayan-relay/config, written by relay-vps-setup.sh.

set -euo pipefail

CONF_DIR=/etc/kayan-relay
CONF_FILE="$CONF_DIR/config"
CLIENT_DIR="$CONF_DIR/clients"
REVOKED_DIR="$CONF_DIR/revoked"
WG_CONF=/etc/wireguard/wg0.conf
CANDIDATE_PORTS="3000 3001 3002 3003 3010 3020"

say()  { printf '\n\033[1m== %s\033[0m\n' "$*"; }
ok()   { printf '   [ok] %s\n' "$*"; }
warn() { printf '   [!] %s\n' "$*"; }
die()  { printf '\n[stopped] %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "run as root"
[ -f "$CONF_FILE" ] || die "$CONF_FILE is missing; run relay-vps-setup.sh first"
# shellcheck disable=SC1090
. "$CONF_FILE"
: "${RELAY_DOMAIN:?}" "${WG_INTERFACE:?}" "${TUNNEL_PREFIX:?}"
mkdir -p "$CLIENT_DIR" "$REVOKED_DIR"
chmod 700 "$CONF_DIR" "$CLIENT_DIR" "$REVOKED_DIR"

state_file() { printf '%s/%s.json' "$CLIENT_DIR" "$1"; }
site_name()  { printf 'kayan-%s' "$1"; }

check_name() {
  case "$1" in
    ''|*[!a-z0-9-]*) die "name must be lower-case letters, digits and dashes (got '$1')" ;;
  esac
  [ "${#1}" -le 32 ] || die "name is too long (32 characters maximum)"
  case "$1" in
    -*|*-) die "name must not start or end with a dash" ;;
  esac
}

next_ip() {
  local n ip
  for n in $(seq 2 254); do
    ip="${TUNNEL_PREFIX}.${n}"
    if ! grep -q "AllowedIPs *= *${ip}/32" "$WG_CONF" 2>/dev/null \
       && ! grep -rqs "\"ip\": \"${ip}\"" "$CLIENT_DIR" 2>/dev/null; then
      printf '%s' "$ip"; return 0
    fi
  done
  die "no free address left in ${TUNNEL_PREFIX}.0/24"
}

sync_wg() {
  wg syncconf "$WG_INTERFACE" <(wg-quick strip "$WG_INTERFACE")
}

write_upstream() { # name ip primary_port
  local name="$1" ip="$2" primary="$3" p out=""
  for p in $CANDIDATE_PORTS; do
    if [ "$p" = "$primary" ]; then
      out="${out}    server ${ip}:${p} max_fails=1 fail_timeout=10s;\n"
    else
      out="${out}    server ${ip}:${p} backup;\n"
    fi
  done
  cat > "/etc/nginx/conf.d/kayan-upstream-$(site_name "$name").conf" <<EOF
# Managed by relay-ctl for customer "$name". Edits are overwritten.
upstream kayan_${name//-/_} {
$(printf "%b" "$out")}
EOF
}

write_site() { # name
  local name="$1" fqdn="$1.$RELAY_DOMAIN"
  cat > "/etc/nginx/sites-available/$(site_name "$name")" <<EOF
# Managed by relay-ctl for customer "$name". Edits are overwritten.
# certbot adds the listen 443 ssl lines and the redirect to this block.
server {
    listen 80;
    listen [::]:80;
    server_name ${fqdn};

    client_max_body_size 32m;
    limit_req zone=kayan burst=40 nodelay;
    limit_req_status 429;
    limit_conn kayan_conn 40;

    proxy_http_version 1.1;
    proxy_set_header Host              \$host;
    proxy_set_header X-Real-IP         \$remote_addr;
    proxy_set_header X-Forwarded-For   \$remote_addr;
    proxy_set_header X-Forwarded-Proto \$scheme;
    proxy_set_header X-Forwarded-Host  \$host;
    proxy_connect_timeout 10s;
    proxy_read_timeout   120s;
    proxy_send_timeout   120s;
    proxy_next_upstream error timeout;

    location / { proxy_pass http://kayan_${name//-/_}; }
}
EOF
  ln -sf "/etc/nginx/sites-available/$(site_name "$name")" \
         "/etc/nginx/sites-enabled/$(site_name "$name")"
  nginx -t >/dev/null || { rm -f "/etc/nginx/sites-enabled/$(site_name "$name")"; die "nginx rejected the site for $name"; }
  systemctl reload nginx
}

cmd_add() {
  local name="${1:-}"; shift || true
  local port=3000 skip_dns=0
  while [ $# -gt 0 ]; do
    case "$1" in
      --port) port="${2:-}"; shift 2 ;;
      --skip-dns) skip_dns=1; shift ;;
      *) die "unknown option: $1" ;;
    esac
  done
  check_name "$name"
  [ -f "$(state_file "$name")" ] && die "customer '$name' already exists (see: relay-ctl show $name)"
  case " $CANDIDATE_PORTS " in *" $port "*) ;; *) die "port must be one of: $CANDIDATE_PORTS" ;; esac

  local fqdn="$name.$RELAY_DOMAIN"
  local ip; ip="$(next_ip)"
  local priv pub
  priv="$(wg genkey)"; pub="$(printf '%s' "$priv" | wg pubkey)"
  local hub_pub; hub_pub="$(wg show "$WG_INTERFACE" public-key 2>/dev/null || true)"
  [ -n "$hub_pub" ] || die "the tunnel interface $WG_INTERFACE is not running (systemctl start wg-quick@$WG_INTERFACE)"

  say "Customer $name — $fqdn — tunnel ${ip}"
  umask 077
  cat >> "$WG_CONF" <<EOF

# kayan-relay: ${name}
[Peer]
PublicKey  = ${pub}
AllowedIPs = ${ip}/32
EOF
  chmod 600 "$WG_CONF"
  sync_wg
  ok "peer added to the tunnel"

  if [ "$skip_dns" -eq 0 ]; then
    local public_ip resolved
    public_ip="$(curl -fsS --max-time 8 https://api.ipify.org 2>/dev/null || true)"
    resolved="$(getent ahostsv4 "$fqdn" 2>/dev/null | awk '{print $1}' | sort -u | tr '\n' ' ' || true)"
    if [ -z "$resolved" ]; then
      die "no DNS record for $fqdn yet. Add: $fqdn  A  ${public_ip:-<relay ip>} then run the same command again, or pass --skip-dns."
    fi
    if [ -n "$public_ip" ] && ! printf '%s' "$resolved" | grep -qw "$public_ip"; then
      die "$fqdn resolves to $resolved, not to this relay (${public_ip}). Fix the record first."
    fi
    ok "DNS points here ($resolved)"
  else
    warn "DNS check skipped"
  fi

  write_upstream "$name" "$ip" "$port"
  write_site "$name"
  ok "nginx site written (primary ${ip}:${port})"

  if [ "$skip_dns" -eq 0 ]; then
    if certbot --nginx -d "$fqdn" --non-interactive --agree-tos -m "$ACME_EMAIL" \
         --redirect --keep-until-expiring >/tmp/relay-certbot-"$name".log 2>&1; then
      nginx -t >/dev/null && systemctl reload nginx
      ok "certificate issued for $fqdn"
    else
      warn "certificate step failed; see /tmp/relay-certbot-$name.log — the site still serves plain HTTP"
    fi
  fi

  cat > "$(state_file "$name")" <<EOF
{
  "name": "$name",
  "fqdn": "$fqdn",
  "ip": "$ip",
  "port": $port,
  "publicKey": "$pub",
  "createdAt": "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
}
EOF
  chmod 600 "$(state_file "$name")"

  cat > "$CLIENT_DIR/$name.conf" <<EOF
# KAYAN relay tunnel for "$name" ($fqdn).
# Copy this file to the customer's Windows server and install it with
# kayan-relay-client.ps1. It contains a private key: never send it by chat,
# never put it in a repository, delete the copy you used when done.
[Interface]
PrivateKey = ${priv}
Address    = ${ip}/32

[Peer]
PublicKey  = ${hub_pub}
Endpoint   = ${RELAY_DOMAIN}:${WG_PORT}
AllowedIPs = ${TUNNEL_PREFIX}.1/32
PersistentKeepalive = 25
EOF
  chmod 600 "$CLIENT_DIR/$name.conf"

  say "Done. On the customer's Windows server (as administrator)"
  cat <<EOF

  1. Copy the tunnel file there:
       scp root@${RELAY_DOMAIN}:/etc/kayan-relay/clients/${name}.conf .

  2. Then, in an elevated PowerShell, from the folder holding both files:
       .\kayan-relay-client.ps1 -ConfigFile .\${name}.conf -ServerAddress https://${fqdn}

  3. Check from anywhere:
       curl https://${fqdn}/api/v1/health
EOF
}

cmd_show() {
  local name="${1:-}"; check_name "$name"
  [ -f "$CLIENT_DIR/$name.conf" ] || die "no customer '$name'"
  local fqdn ip
  fqdn="$(jq -r .fqdn "$(state_file "$name")")"
  ip="$(jq -r .ip "$(state_file "$name")")"
  say "$name — $fqdn — $ip"
  cat "$CLIENT_DIR/$name.conf"
  printf '\n   .\\kayan-relay-client.ps1 -ConfigFile .\\%s.conf -ServerAddress https://%s\n' "$name" "$fqdn"
}

cmd_test() {
  local name="${1:-}"; check_name "$name"
  [ -f "$(state_file "$name")" ] || die "no customer '$name'"
  local ip; ip="$(jq -r .ip "$(state_file "$name")")"
  say "Probing $ip over the tunnel"
  local p code
  for p in $CANDIDATE_PORTS; do
    code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 "http://${ip}:${p}/api/v1/health" || true)"
    if [ "$code" = "200" ]; then ok "port $p answers 200"; else printf '   [--] port %s: %s\n' "$p" "${code:-no answer}"; fi
  done
}

cmd_setport() {
  local name="${1:-}" port="${2:-}"; check_name "$name"
  [ -f "$(state_file "$name")" ] || die "no customer '$name'"
  case " $CANDIDATE_PORTS " in *" $port "*) ;; *) die "port must be one of: $CANDIDATE_PORTS" ;; esac
  local ip tmp
  ip="$(jq -r .ip "$(state_file "$name")")"
  tmp="$(mktemp)"; jq --argjson p "$port" '.port = $p' "$(state_file "$name")" > "$tmp"
  mv "$tmp" "$(state_file "$name")"; chmod 600 "$(state_file "$name")"
  write_upstream "$name" "$ip" "$port"
  nginx -t >/dev/null && systemctl reload nginx
  ok "primary port for $name is now $port"
}

cmd_revoke() {
  local name="${1:-}"; check_name "$name"
  [ -f "$(state_file "$name")" ] || die "no customer '$name'"
  local fqdn; fqdn="$(jq -r .fqdn "$(state_file "$name")")"
  say "Revoking $name ($fqdn)"
  local tmp; tmp="$(mktemp)"
  awk -v name="$name" '
    /^# kayan-relay: / {
      if ($0 == "# kayan-relay: " name) { skip = 1; next }
      skip = 0
    }
    skip { next }
    { print }
  ' "$WG_CONF" > "$tmp"
  cat "$tmp" > "$WG_CONF"; rm -f "$tmp"; chmod 600 "$WG_CONF"
  sync_wg
  ok "key removed from the tunnel — the customer is cut off now"

  rm -f "/etc/nginx/sites-enabled/$(site_name "$name")"
  rm -f "/etc/nginx/sites-available/$(site_name "$name")"
  rm -f "/etc/nginx/conf.d/kayan-upstream-$(site_name "$name").conf"
  nginx -t >/dev/null && systemctl reload nginx
  ok "site removed"

  local stamp; stamp="$(date -u +%Y%m%dT%H%M%SZ)"
  [ -f "$CLIENT_DIR/$name.conf" ] && mv "$CLIENT_DIR/$name.conf" "$REVOKED_DIR/$name-$stamp.conf"
  mv "$(state_file "$name")" "$REVOKED_DIR/$name-$stamp.json"
  warn "certificate kept (certbot certificates). Remove it with: certbot delete --cert-name $fqdn"
}

cmd_health() {
  local minutes=10
  while [ $# -gt 0 ]; do
    case "$1" in --minutes) minutes="${2:-10}"; shift 2 ;; *) die "unknown option: $1" ;; esac
  done
  local problems=0 f name fqdn pub hs age
  shopt -s nullglob
  for f in "$CLIENT_DIR"/*.json; do
    name="$(jq -r .name "$f")"; fqdn="$(jq -r .fqdn "$f")"
    pub="$(jq -r .publicKey "$f")"
    hs="$(wg show "$WG_INTERFACE" latest-handshakes 2>/dev/null | awk -v k="$pub" '$1==k {print $2}' || true)"
    age=999999
    [ -n "${hs:-}" ] && [ "$hs" != "0" ] && age=$(( $(date +%s) - hs ))
    if [ "$age" -gt $(( minutes * 60 )) ]; then
      printf 'PROBLEM tunnel silent: %s (%s), last handshake %s minutes ago\n' \
        "$name" "$fqdn" "$(( age / 60 ))"
      problems=$((problems + 1))
    fi
    if [ -f "/etc/letsencrypt/live/$fqdn/cert.pem" ]; then
      local end days
      end="$(openssl x509 -enddate -noout -in "/etc/letsencrypt/live/$fqdn/cert.pem" | cut -d= -f2)"
      days=$(( ( $(date -d "$end" +%s) - $(date +%s) ) / 86400 ))
      if [ "$days" -lt 14 ]; then
        printf 'PROBLEM certificate expires in %s days: %s\n' "$days" "$fqdn"
        problems=$((problems + 1))
      fi
    else
      printf 'PROBLEM no certificate found for %s\n' "$fqdn"
      problems=$((problems + 1))
    fi
  done
  shopt -u nullglob
  [ "$problems" -eq 0 ] && { echo "all customers reachable, certificates in date"; return 0; }
  return 1
}

cmd_list() {
  say "Customers"
  local f name fqdn ip
  shopt -s nullglob
  local any=0
  for f in "$CLIENT_DIR"/*.json; do
    any=1
    name="$(jq -r .name "$f")"; fqdn="$(jq -r .fqdn "$f")"; ip="$(jq -r .ip "$f")"
    local last handshake="never"
    handshake="$(wg show "$WG_INTERFACE" latest-handshakes 2>/dev/null | awk -v k="$(jq -r .publicKey "$f")" '$1==k {print $2}' || true)"
    if [ -n "$handshake" ] && [ "$handshake" != "0" ]; then
      last="$(date -u -d "@$handshake" +%Y-%m-%dT%H:%M:%SZ)"
    else
      last="never"
    fi
    printf '   %-20s %-40s %-12s last handshake: %s\n' "$name" "$fqdn" "$ip" "$last"
  done
  [ "$any" -eq 1 ] || printf '   (none yet — relay-ctl add <name>)\n'
  shopt -u nullglob
}

cmd_status() {
  say "Tunnel $WG_INTERFACE"
  wg show "$WG_INTERFACE"
  say "nginx"
  systemctl is-active nginx
  say "Certificates"
  certbot certificates 2>/dev/null | grep -E 'Certificate Name|Domains|Expiry' || true
}

case "${1:-}" in
  add)     shift; cmd_add "$@" ;;
  show)    shift; cmd_show "$@" ;;
  test)    shift; cmd_test "$@" ;;
  setport) shift; cmd_setport "$@" ;;
  revoke)  shift; cmd_revoke "$@" ;;
  list)    cmd_list ;;
  status)  cmd_status ;;
  health)  shift; cmd_health "$@" ;;
  *) sed -n '2,16p' "$0"; exit 1 ;;
esac
