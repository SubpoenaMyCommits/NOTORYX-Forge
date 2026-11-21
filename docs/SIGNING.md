# Signing the installers

Unsigned builds work, but macOS asks people to right-click → Open and Windows
SmartScreen warns. The release build signs by itself as soon as the secrets
below exist in this repo (Settings → Secrets and variables → Actions). Until
then it builds unsigned, exactly as before. Nothing else needs to change.

## Mac: Developer ID + notarization

Needs an Apple Developer Program membership (US$99 a year).

1. In Xcode or developer.apple.com, create a **Developer ID Application**
   certificate. Export it from Keychain Access as a `.p12` with a password.
2. Make an **app-specific password** for your Apple ID at account.apple.com.
3. Add these repository **secrets**:

| Secret | What goes in it |
|---|---|
| `APPLE_CERTIFICATE` | The `.p12`, base64: `base64 -i cert.p12 \| pbcopy` |
| `APPLE_CERTIFICATE_PASSWORD` | The `.p12` export password |
| `APPLE_SIGNING_IDENTITY` | e.g. `Developer ID Application: Your Name (TEAMID)` |
| `APPLE_ID` | Your Apple ID email |
| `APPLE_PASSWORD` | The app-specific password |
| `APPLE_TEAM_ID` | Your 10-character team ID |

The Mac build then signs the app with hardened runtime and sends it to Apple
for notarization; the `.dmg` opens with a normal double-click.

## Windows: Azure Artifact Signing

Windows code-signing certificates can no longer be exported as files, so the
build uses Microsoft's Azure Artifact Signing (formerly Trusted Signing),
about US$10 a month.

1. In the Azure portal create an **Artifact Signing account**, a
   **certificate profile** (Public Trust) and finish identity validation.
2. Create an **app registration** with a client secret and give it the
   *Artifact Signing Certificate Profile Signer* role on the account.
3. Add repository **secrets** `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`,
   `AZURE_TENANT_ID`, and repository **variables**:

| Variable | Example |
|---|---|
| `TRUSTED_SIGNING_ENDPOINT` | `https://eus.codesigning.azure.net` |
| `TRUSTED_SIGNING_ACCOUNT` | your account name |
| `TRUSTED_SIGNING_PROFILE` | your certificate profile name |

## Linux and the Pi

`.deb` and `.AppImage` files aren't signed; the `SHA256SUMS` file on each
release is how people check a download.

## Checking

Run the **Release build** workflow. Its log says "will be signed" or
"stays unsigned" for the Mac and Windows jobs. On a Mac,
`spctl -a -vv "/Applications/NOTORYX Forge.app"` should say
`source=Notarized Developer ID`.
