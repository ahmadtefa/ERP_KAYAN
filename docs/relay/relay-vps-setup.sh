#!/usr/bin/env bash
# kayan-relay — VPS bootstrap (Ubuntu 24.04 LTS)
#
# Run once, as root, on a fresh server:
#   sudo bash relay-vps-setup.sh --domain relay.example.com --email you@example.com
#
# It installs WireGuard (hub), nginx, certbot and ufw, creates the tunnel
# network, and installs relay-ctl for adding customers. It is safe to run a
# second time: it never regenerates the hub key, because that would cut every
# customer off at once.

set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
CONF_DIR=/etc/kayan-relay
CONF_FILE="$CONF_DIR/config"
WG_DIR=/etc/wireguard
WG_IF=wg0
WG_PORT=51820
TUNNEL_PREFIX=10.77.0
DOMAIN=
EMAIL=
SSH_PORT=22

say()  { printf '\n\033[1m== %s\033[0m\n' "$*"; }
ok()   { printf '   [ok] %s\n' "$*"; }
warn() { printf '   [!] %s\n' "$*"; }
die()  { printf '\n[stopped] %s\n' "$*" >&2; exit 1; }

while [ $# -gt 0 ]; do
  case "$1" in
    --domain)   DOMAIN="${2:-}"; shift 2 ;;
    --email)    EMAIL="${2:-}"; shift 2 ;;
    --ssh-port) SSH_PORT="${2:-}"; shift 2 ;;
    --port)     WG_PORT="${2:-}"; shift 2 ;;
    --tunnel)   TUNNEL_PREFIX="${2:-}"; shift 2 ;;
    -h|--help)  sed -n '2,12p' "$0"; exit 0 ;;
    *) die "unknown option: $1" ;;
  esac
done

[ "$(id -u)" -eq 0 ] || die "run this as root (sudo bash $0 ...)"
[ -n "$DOMAIN" ] || die "--domain is required, for example --domain relay.example.com"
[ -n "$EMAIL" ]  || die "--email is required for Let's Encrypt (it is not published anywhere)"

case "$DOMAIN" in
  *.*) ;;
  *) die "--domain must look like relay.example.com" ;;
esac

. /etc/os-release 2>/dev/null || true
[ "${ID:-}" = ubuntu ] || warn "this script was written for Ubuntu 24.04; ${PRETTY_NAME:-this system} may differ"

say "1/8  Packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq wireguard wireguard-tools nginx certbot python3-certbot-nginx \
  ufw curl dnsutils ca-certificates openssl jq unattended-upgrades >/dev/null
# Security updates install themselves; a relay that stops patching is a relay
# that eventually belongs to someone else.
dpkg-reconfigure -f noninteractive unattended-upgrades >/dev/null 2>&1 || true
ok "wireguard, nginx, certbot, ufw installed"

say "2/8  Tunnel network"
# No forwarding between customers, ever. The relay only talks to each peer
# itself (it is the HTTPS proxy), so nothing needs to be routed.
printf 'net.ipv4.ip_forward = 0\n' > /etc/sysctl.d/99-kayan-relay.conf
sysctl -q --system
# Belt and braces in case something else (docker) turned forwarding on later.
iptables -C FORWARD -i "$WG_IF" -o "$WG_IF" -j DROP 2>/dev/null \
  || iptables -I FORWARD -i "$WG_IF" -o "$WG_IF" -j DROP
ok "ip_forward=0 and peer-to-peer forwarding dropped"

mkdir -p "$CONF_DIR/clients" "$CONF_DIR/revoked"
chmod 700 "$CONF_DIR"
mkdir -p /var/www/kayan-relay

say "3/8  WireGuard hub key and interface"
mkdir -p "$WG_DIR"
chmod 700 "$WG_DIR"
if [ -f "$WG_DIR/$WG_IF.conf" ]; then
  ok "existing $WG_DIR/$WG_IF.conf kept (hub key unchanged)"
else
  HUB_PRIVATE="$(wg genkey)"
  HUB_PUBLIC="$(printf '%s' "$HUB_PRIVATE" | wg pubkey)"
  umask 077
  cat > "$WG_DIR/$WG_IF.conf" <<EOF
# kayan-relay hub. One [Peer] block per customer, added by relay-ctl.
[Interface]
Address    = ${TUNNEL_PREFIX}.1/24
ListenPort = ${WG_PORT}
PrivateKey = ${HUB_PRIVATE}
EOF
  chmod 600 "$WG_DIR/$WG_IF.conf"
  ok "hub key created"
fi
HUB_PUBLIC="$(wg show "$WG_IF" public-key 2>/dev/null || \
  awk '/^PrivateKey/ {print $3}' "$WG_DIR/$WG_IF.conf" | wg pubkey)"
systemctl enable --now "wg-quick@$WG_IF" >/dev/null 2>&1 || true
wg show "$WG_IF" >/dev/null 2>&1 || die "the tunnel interface did not come up; check: journalctl -u wg-quick@$WG_IF"
ok "interface $WG_IF up on ${TUNNEL_PREFIX}.1"

say "4/8  Firewall"
ufw --force reset >/dev/null
ufw default deny incoming >/dev/null
ufw default allow outgoing >/dev/null
ufw allow "$SSH_PORT"/tcp  comment 'ssh'      >/dev/null
ufw allow 80/tcp          comment 'http-acme' >/dev/null
ufw allow 443/tcp         comment 'https'     >/dev/null
ufw allow "$WG_PORT"/udp  comment 'wireguard' >/dev/null
ufw --force enable >/dev/null
ok "open: $SSH_PORT/tcp, 80/tcp, 443/tcp, $WG_PORT/udp — nothing else"

say "5/8  nginx defaults"
cat > /etc/nginx/conf.d/kayan-relay.conf <<'EOF'
# Shared settings for every relayed KAYAN server.
limit_req_zone $binary_remote_addr zone=kayan:10m rate=20r/s;
limit_conn_zone $binary_remote_addr zone=kayan_conn:10m;
server_tokens off;

# Anything that is not one of the configured customers gets nothing at all.
# Without this block nginx would hand an unknown Host to whichever customer's
# site happens to be first, which shows one company's program to a stranger.
server {
    listen 80 default_server;
    listen [::]:80 default_server;
    listen 443 ssl default_server;
    listen [::]:443 ssl default_server;
    server_name _;
    ssl_reject_handshake on;
    return 444;
}
EOF
rm -f /etc/nginx/sites-enabled/default
nginx -t >/dev/null || die "nginx rejected its own configuration; run: nginx -t"
systemctl enable --now nginx >/dev/null 2>&1
systemctl reload nginx
ok "nginx running"

say "6/8  Relay settings file"
umask 077
cat > "$CONF_FILE" <<EOF
# kayan-relay settings. Read by relay-ctl. Do not commit this file anywhere.
RELAY_DOMAIN=${DOMAIN}
ACME_EMAIL=${EMAIL}
WG_INTERFACE=${WG_IF}
WG_PORT=${WG_PORT}
TUNNEL_PREFIX=${TUNNEL_PREFIX}
EOF
chmod 600 "$CONF_FILE"
ok "$CONF_FILE written"

say "7/8  relay-ctl"
if [ -f "$SCRIPT_DIR/relay-ctl.sh" ]; then
  install -m 0755 "$SCRIPT_DIR/relay-ctl.sh" /usr/local/sbin/relay-ctl
  ok "installed /usr/local/sbin/relay-ctl"
else
  warn "relay-ctl.sh was not next to this script; copy it to /usr/local/sbin/relay-ctl later"
fi

say "8/8  What to do next"
PUBLIC_IP="$(curl -fsS --max-time 8 https://api.ipify.org 2>/dev/null || ip -4 route get 1.1.1.1 | awk '{print $7; exit}')"
cat <<EOF

  Relay host      : ${PUBLIC_IP:-<unknown>}
  Hub public key  : ${HUB_PUBLIC}
  Relay domain    : ${DOMAIN}
  Tunnel          : ${TUNNEL_PREFIX}.1 (hub), customers get ${TUNNEL_PREFIX}.2 upward

  For each customer:
    1. In the DNS panel add:   <name>.${DOMAIN}   A   ${PUBLIC_IP:-<relay ip>}
    2. Then run:               relay-ctl add <name>
       It prints the tunnel file to copy to that customer's Windows server.

  Check the relay itself at any time with:   relay-ctl list
EOF
