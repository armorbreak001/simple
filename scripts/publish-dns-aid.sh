#!/usr/bin/env bash
#
# Publish a DNS for AI Discovery (DNS-AID) record via the Cloudflare API.
#
# Why this script exists: Cloudflare's dashboard SVCB editor is fiddly — the
# "name" field must be the LABELS ONLY ("_index._agents"), and it silently
# appends the zone. Entering the full FQDN doubles the zone suffix; a malformed
# "value" field saves nothing. This script goes straight to the API so the
# record lands correctly the first time. It is idempotent (creates or updates).
#
# Spec: draft-mozleywilliams-dnsop-dnsaid + RFC 9460 (SVCB). Validated by
# isitagentready.com over DNS-over-HTTPS; the zone must be DNSSEC-signed
# (superdupersimple.com already is).
#
# Usage:
#   export CLOUDFLARE_API_TOKEN=...   # token with Zone:DNS:Edit on the zone
#   ./scripts/publish-dns-aid.sh [domain] [record-name] [target]
#
# Defaults: domain=superdupersimple.com, record=_index._agents, target=<domain>
#
# Create the token at https://dash.cloudflare.com/profile/api-tokens
#   → "Edit zone DNS" template → Zone Resources: superdupersimple.com
# Rotate/delete it after use.

set -euo pipefail

DOMAIN="${1:-superdupersimple.com}"
LABEL="${2:-_index._agents}"      # DNS-AID entrypoint; _a2a._agents also valid
TARGET="${3:-$DOMAIN}"            # must have a valid public TLS cert (no underscores)
FQDN="${LABEL}.${DOMAIN}"
VALUE='alpn="h3,h2,http/1.1" port=443'
TTL=300

TOKEN="${CLOUDFLARE_API_TOKEN:-${CF_API_TOKEN:-}}"
if [[ -z "$TOKEN" ]]; then
  echo "ERROR: set CLOUDFLARE_API_TOKEN (or CF_API_TOKEN) to a token with Zone:DNS:Edit." >&2
  exit 1
fi

API="https://api.cloudflare.com/client/v4"
auth=(-H "Authorization: Bearer ${TOKEN}" -H "Content-Type: application/json")

echo "→ Looking up zone id for ${DOMAIN} ..."
ZONE_ID="$(curl -fsS "${auth[@]}" "${API}/zones?name=${DOMAIN}" | python3 -c 'import sys,json;r=json.load(sys.stdin)["result"];print(r[0]["id"] if r else "")')"
if [[ -z "$ZONE_ID" ]]; then
  echo "ERROR: zone ${DOMAIN} not found for this token. Check the token's Zone Resources." >&2
  exit 1
fi
echo "  zone id: ${ZONE_ID}"

# Build the record payload. name MUST be the complete FQDN (Cloudflare API, not the UI).
read -r -d '' PAYLOAD <<JSON || true
{
  "type": "SVCB",
  "name": "${FQDN}",
  "ttl": ${TTL},
  "comment": "DNS-AID entrypoint (draft-mozleywilliams-dnsop-dnsaid)",
  "data": { "priority": 1, "target": "${TARGET}", "value": "alpn=\"h3,h2,http/1.1\" port=443" }
}
JSON

echo "→ Checking for an existing SVCB record at ${FQDN} ..."
REC_ID="$(curl -fsS "${auth[@]}" "${API}/zones/${ZONE_ID}/dns_records?type=SVCB&name=${FQDN}" | python3 -c 'import sys,json;r=json.load(sys.stdin)["result"];print(r[0]["id"] if r else "")')"

if [[ -n "$REC_ID" ]]; then
  echo "  updating existing record ${REC_ID} ..."
  RESP="$(curl -fsS -X PUT "${auth[@]}" "${API}/zones/${ZONE_ID}/dns_records/${REC_ID}" --data "${PAYLOAD}")"
else
  echo "  creating new record ..."
  RESP="$(curl -fsS -X POST "${auth[@]}" "${API}/zones/${ZONE_ID}/dns_records" --data "${PAYLOAD}")"
fi

OK="$(echo "$RESP" | python3 -c 'import sys,json;print(json.load(sys.stdin).get("success"))')"
if [[ "$OK" != "True" ]]; then
  echo "ERROR: Cloudflare API rejected the record:" >&2
  echo "$RESP" | python3 -m json.tool >&2 || echo "$RESP" >&2
  exit 1
fi
echo "✅ Record written:"
echo "$RESP" | python3 -c 'import sys,json;d=json.load(sys.stdin)["result"];print("   ",d["name"],d["type"],"→",d.get("content") or d.get("data"))'

echo "→ Verifying over DNS-over-HTTPS (what the scanner uses) ..."
sleep 3
curl -fsS "https://cloudflare-dns.com/dns-query?name=${FQDN}&type=SVCB" -H "accept: application/dns-json" \
  | python3 -c 'import sys,json;d=json.load(sys.stdin);a=d.get("Answer",[]);print("   AD (DNSSEC validated):",d.get("AD"));print("   Answer:",a[0]["data"] if a else "(none yet — may take a minute)")'

echo
echo "Done. Re-scan: curl -fsS -X POST https://isitagentready.com/api/scan -H 'content-type: application/json' -d '{\"url\":\"https://${DOMAIN}\"}'"
