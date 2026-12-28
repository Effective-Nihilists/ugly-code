# Opening desktop links on a phone

With phone access enabled on a connected computer, tap a local file or loopback link in a remote Ugly Code session. Ordinary web links keep their existing behavior.

## Files

Source links can include a position such as `src/main.ts:10:2` or `src/main.ts#L10`. HTML and Markdown open rendered, with a source view available. Images, media and PDF previews depend on the phone's browser support.

The desktop reads files on demand. The chunk reader allows the session workspace, its private uploads, and exact paths recorded by completed write tools for that session. A path pasted into a message gives no additional permission. Save shell-generated files in the project and keep their assets there too. The chunk reader limits files to 32 MiB and the text fallback to 2 MiB.

## Development sites

Confirm the computer and origin before opening a site. The site can submit requests to that local service, including writes. Only approve services you trust. Use the size tabs to try different viewport widths. Copy and Open on computer use the original link. Ask agent adds it to your draft. Attach screenshot captures the Studio mobile screen or opens the image picker in a browser. Review the attachment before sending.

Each preview uses an outbound desktop WebSocket and a separate temporary browser origin. The host checks the loopback destination of every request. The browser redeems a single-use ticket through a form POST and receives a host-only secure cookie. Closing the preview or disconnecting the desktop closes the bridge. After five minutes idle or thirty minutes total, reopen the original link.

Use relative or root-relative URLs and same-origin WebSockets. Cross-origin redirects, other local ports, service workers, untrusted HTTPS certificates, and upstream cookies or authorization headers are unsupported. A site requiring an authenticated browser session may fail. HTTP uploads are limited to 256 KiB and responses to 64 MiB. The local Node development server does not issue preview grants.

## Production rollout

1. Use a proxied wildcard DNS record for `*.ugly.bot` with an originless target (`AAAA 100::`). This also resolves otherwise undefined names in the zone. Keep explicit records for other services. A single label such as `<uuid>-preview.ugly.bot` uses the existing first-level wildcard certificate. Route only `*-preview.ugly.bot/*` to the same Ugly Code Worker as `code.ugly.bot`, preserving the request host, HTTP methods and WebSocket upgrades. Exclude preview traffic from caching and request body logging.
2. Deploy Ugly Code with the PREVIEW binding for PreviewDO. Verify that an unauthenticated request to a fresh `<uuid>-preview.ugly.bot` hostname gets the preview gateway's 403. File previews use the existing session relay and need no wildcard route.
3. Load the updated desktop task and phone client. Open a local site linked in chat. Check a nested URL with a query and fragment, a relative asset, a form and hot reload. Close the preview and verify that the previous preview origin refuses further requests. Never publish the activation ticket or host key.

The Worker integration test in `tests/unit/harness/previewGateway.test.ts` uses Miniflare and real loopback HTTP and WebSocket servers. The browser test in `tests/e2e/harness-codex.spec.ts` uses a simulated phone relay and preview origin. Neither requires production DNS.

## Diagnosing a failed launch on a phone

When a preview with an `ugly-launch` meta tag reports a startup failure, expand **Startup error details** inside the preview. The panel shows up to 4,096 characters of the runtime’s `data-error` message. Review it for private information before including an expanded screenshot in feedback.

The gateway adds the observer to iframe HTML navigations. It stops on the first successful launch or failure. The phone verifies the preview origin and frame before logging a known runtime message or “Other startup error” plus the secure context, WebGPU API and WebAssembly JSPI flags. WebGPU API presence does not guarantee adapter or device creation. Arbitrary error text and stacks stay inside the preview. Failures before the runtime sets `data-error` do not produce this report.
