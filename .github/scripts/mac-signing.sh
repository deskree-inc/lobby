#!/bin/bash
# Makes a GitHub Mac ready to sign and notarise Lobby (ADR 0101): a keychain of its own holding the Developer ID
# certificate and the notary key, and the names scripts/package.mjs reads, for the steps after this one. Any options
# are passed on to `notarytool store-credentials`, which by default asks Apple whether the key works.
#
# It reads APPLE_CERTIFICATE (the certificate and its private key as a .p12, in base64), APPLE_CERTIFICATE_PASSWORD,
# APPLE_API_KEY (the text of the .p8), APPLE_API_KEY_ID and APPLE_API_ISSUER, and prints none of them.
set -euo pipefail

missing=()
for name in APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD APPLE_API_KEY APPLE_API_KEY_ID APPLE_API_ISSUER; do
  [ -n "${!name:-}" ] || missing+=("$name")
done
if [ ${#missing[@]} -gt 0 ]; then
  echo "::error::The release environment has no ${missing[*]}. ADR 0101 says what each one is."
  exit 1
fi

files=$(mktemp -d "$RUNNER_TEMP/signing.XXXXXX")
trap 'rm -rf "$files"' EXIT
keychain="$RUNNER_TEMP/lobby-release.keychain-db"
password=$(openssl rand -hex 32)

umask 077
printf '%s' "$APPLE_CERTIFICATE" | base64 --decode > "$files/certificate.p12" || {
  echo "::error::APPLE_CERTIFICATE is not base64."
  exit 1
}
printf '%s\n' "$APPLE_API_KEY" > "$files/key.p8"

security create-keychain -p "$password" "$keychain"
security set-keychain-settings -lut 7200 "$keychain"
security unlock-keychain -p "$password" "$keychain"
security import "$files/certificate.p12" -k "$keychain" -P "$APPLE_CERTIFICATE_PASSWORD" -f pkcs12 -T /usr/bin/codesign
security set-key-partition-list -S apple-tool:,apple: -s -k "$password" "$keychain" > /dev/null
security list-keychains -d user -s "$keychain" $(security list-keychains -d user | tr -d '"')

identities=$(security find-identity -v -p codesigning "$keychain" | sed -n 's/.*"\(Developer ID Application: .*\)"$/\1/p')
if [ -z "$identities" ] || [ "$(printf '%s\n' "$identities" | wc -l)" -ne 1 ]; then
  echo "::error::APPLE_CERTIFICATE must hold one valid Developer ID Application certificate with its private key. macOS finds:"
  security find-identity -p codesigning "$keychain"
  exit 1
fi

# The runner's usual Xcode, 16.4, has a notarytool that crashes as soon as it uses an API key. The newest one works.
xcode=$(ls -d /Applications/Xcode_*.app | sort -V | tail -1)
export DEVELOPER_DIR="$xcode/Contents/Developer"
echo "Notarising with $xcode"

xcrun notarytool store-credentials lobby-release --keychain "$keychain" \
  --key "$files/key.p8" --key-id "$APPLE_API_KEY_ID" --issuer "$APPLE_API_ISSUER" "$@"

{
  echo "DEVELOPER_DIR=$DEVELOPER_DIR"
  echo "LOBBY_SIGN_IDENTITY=$identities"
  echo "LOBBY_NOTARY_PROFILE=lobby-release"
  echo "LOBBY_NOTARY_KEYCHAIN=$keychain"
} >> "$GITHUB_ENV"
