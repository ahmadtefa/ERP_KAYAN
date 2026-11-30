# مولّد مفاتيح ترخيص كيان / KAYAN licence generator

أداة المورّد. **لا تُشحن مع البرنامج ولا تُثبَّت عند العميل.**
The supplier's key generator. **Never shipped to a customer, never installed
with the program.** It holds the Ed25519 private key; the product holds only
the public half and can verify, never sign.

## نافذة المشغّل / The operator window

```
KAYAN-Key-Generator.exe            (double-click; opens the page in the browser)
node kayan-license.mjs             (same, from a source checkout)
```

`KAYAN-Key-Generator.exe` is one file. It starts the local page and opens it in the
default browser; a small console window stays open while you work (close it to stop).
No other file, install or runtime is needed. Pick the folder that matches the PC:
`key-generator` (64-bit), `key-generator-x86` (32-bit), `key-generator-arm64` (ARM).
Error 193 means the wrong one for that PC. If the file sits on a removable, network or
cloud-synced drive and does not start, copy it to the local disk first. The CLI and `gui --no-browser` remain
available for development and diagnostics, and every licensing command below
still works unchanged.

## سطر الأوامر / The command line

```
node kayan-license.mjs init
node kayan-license.mjs licence create --ref "customer note" --seats 5 --term 1y
node kayan-license.mjs issue activation --licence lic_xxx --request KYNREQ1.…
node kayan-license.mjs issue renewal    --licence lic_xxx --term 1y
node kayan-license.mjs issue seats      --licence lic_xxx --increase 2
node kayan-license.mjs issue transfer   --licence lic_xxx --machine KM-...
node kayan-license.mjs issue … --dry-run          (preview, nothing signed)
node kayan-license.mjs list
node kayan-license.mjs verify "KYN1.…"
node kayan-license.mjs backup --out D:\kayan-licence-backup
```

- Needs Node 20 or newer and nothing else: no packages, no network. The
  packaged `.exe` bundles the runtime, so the operator needs nothing at all.
- The key directory (default `~/.kayan-license-generator`) is git-ignored and
  is the only place a private key ever lives. The executable contains none.
- Every action is appended to `audit.log` beside the register.

## المصادر والبناء / Source and packaging

| | |
| --- | --- |
| `kayan-license.mjs` | every licensing rule, and the command line |
| `license-gui.mjs` | the local window (no licensing logic of its own) |
| `sea/` | build-time packaging: `esbuild` + Node SEA + `postject` |

```
cd sea && npm ci
node build.mjs --target win32-x64 --out ../dist
node smoke.mjs --exe ../dist/KAYAN-Key-Generator.exe
```

Read [`../../docs/licensing/GENERATOR.md`](../../docs/licensing/GENERATOR.md)
for the operator procedures, and
[`../../docs/licensing/KEY-PROTECTION.md`](../../docs/licensing/KEY-PROTECTION.md)
before issuing the first key.

The public key this tool prints goes into the product as `LICENSE_PUBLIC_KEY`
(or as `public-key.pem` in the licence state folder). The same value is what
the installer installs from `distribution/windows/public-key.pem` when a build
is prepared for a customer.

## Product selector (KAYAN and Almarwa)

`--product kayan` (default) issues `KYN1` keys and reads `KYNREQ1` requests, exactly as before.
`--product almarwa` (or `KAYAN_PRODUCT=almarwa`) issues `ALM1` keys and reads `ALMREQ1` requests.
Both products use the same vendor keypair. The prefix is part of the signed text, so a KAYAN key
cannot activate Almarwa and the other way round. Per-company (format 2) keys exist for KAYAN only.
Example: `node kayan-license.mjs issue activation --licence lic_... --request ALMREQ1... --product almarwa`
