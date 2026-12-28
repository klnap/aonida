# Offline email preview

## Example Usage

From the repository root with workspace packages built, run `bun tooling/email-preview/cli.ts`. Open the printed directory’s `index.html` locally. Pass a new directory as the first argument to keep the captures. Existing output files are never overwritten.

## Use Cases

- Compare an invitation with a rounded button at desktop and phone widths. Both views use the same HTML. Check the text tab for the equivalent action when images are unavailable.
- Select the sign-in code and the invalid fixture to inspect a rendering error. Switch back to Standard to see the fixed display code. No challenge is issued.
- Compare a Polish shipment with a mention. The development shipment includes Polish copy. The registered mention retains its native English fallback.

The fixtures use fictional recipients, no logo, a fixed expiry and inert links. The CLI writes only the static page and synthetic captures.json. It starts no server or delivery adapter. Do not supply real account data. Browser previews cannot establish compatibility with individual mail clients.
