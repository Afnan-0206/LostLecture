# LostLecture — your campus learning resource library

LostLecture organizes slides, notes, PDFs, references and exam-preparation materials by subject. Students can find shared study resources without searching through multiple group chats; contributors and administrators can review and maintain the library.

## Student workflow

1. Browse the subject catalog or search the resource library by keyword, semester, type or tag.
2. Open and bookmark a useful resource; use discussions and study tools where available.
3. Upload a file or submit an external link for review.
4. Track contributions and moderation status; report outdated or inappropriate resources.

Administrators manage subjects, users, approvals and reports. The AI study feature currently uses resource metadata and may return generic fallback content rather than analysis of an actual uploaded document; check summaries and quizzes against course materials.

## Technology

React / Vite / Tailwind frontend; Express REST API; MongoDB / Mongoose; account and role access; Cloudinary or local file storage depending on deployment. The default test/local MongoDB fallback can be ephemeral. Do not rely on it for persistent production data.

## Local development

Use Node.js and npm compatible with the locked packages (a current LTS release is recommended). Work with a disposable local database or dedicated test database. Never point test suites at production data.

```sh
npm --prefix server ci
npm --prefix client ci
```

Copy `server/.env.example` to `server/.env`. Set local API/database/client URL, unique auth/CSRF/cookie secrets, and optional Cloudinary configuration. Keep credentials server-only and excluded from source control. For local MongoDB use your own isolated instance; the backend attempts an in-memory server if it cannot reach local MongoDB. Startup seeds the academic catalog when it is empty.

Start separate terminals:

```sh
npm --prefix server run dev
npm --prefix client run dev
```

Open the local Vite URL and register a test account. The local API normally listens on port 5000. Check `/api/health` for backend availability. Use the root and server environment examples for configuration; never reuse published demo account credentials.

## Verify

```sh
npm --prefix client run build
npm --prefix client run lint
cd server
node tests/integration.test.js
```

Additional tests under `server/tests/` cover auth, CSRF, query injection, rate limiting and path traversal. Run against a disposable environment; no live service is implied by a present test file.

## Directory guide

- `client/src/pages/` — student views, admin views and resource workflows.
- `server/routes/`, `server/controllers/`, `server/models/` — API, permissions and data.
- `server/tests/` — security and integration tests.
- `render.yaml`, `client/public/_redirects` — deployment configuration.

## Deployment and limitations

The previously documented endpoints are [frontend](https://lostlecture.pages.dev/) and [API health check](https://lostlecture-2.onrender.com/api/health). Their current operational status is not guaranteed by this README. Do not deploy until auth, moderation, upload handling, durable storage and public response privacy are reviewed; no claim of independent security certification is made. AI availability depends on provider configuration, and the app is not a substitute for course materials.

### Resource visibility and file storage

The public library and public collections expose approved resources only. A signed-in contributor can review their own pending or rejected submissions; administrators can review all submissions. Resource detail, bookmarks, comments, vote/view and AI study endpoints use the same moderation policy. Editing a resource as a student returns it to review. New uploads stay on the backend and require an authorized resource lookup for download. Use persistent private disk storage; this avoids publishing an unreviewed Cloudinary URL. Existing public Cloudinary assets and previously shared external URLs cannot be revoked by this application alone: audit those separately and move assets to private storage before relying on confidentiality. File checks are format gates, not malware scanning; do not present uploaded files as guaranteed safe.


### Private file storage and legacy links

The non-admin library, resource detail, bookmarks, collections and reports no longer disclose previously generated Cloudinary upload URLs; these are marked unavailable until an administrator moves the file to private storage. Previously shared direct URLs may still resolve externally: the source code cannot revoke them. Do not treat this as a completed legacy migration. Approved ordinary external references still open only on deliberate clicks. Embedded third-party document viewers have been removed so private files or potentially private document links are never automatically sent to another provider. Local files use the authenticated resource-ID download route and their moderation state is rechecked before attachment delivery.

In production set `PRIVATE_UPLOAD_DIR` to an explicitly mounted, writable absolute private directory; do not use temporary container storage. The backend does not silently create a production fallback. See `/api/health` → `privateUploadsReady`: unavailable storage blocks private uploads and downloads while the rest of the library remains usable. Verify persistence across actual container replacement on a dedicated test service before migrating legacy files. An application-level writable-directory check is not proof of a durable mount. Existing Cloudinary object access and legacy migration remain an explicit administrative task, and file signatures are not malware scanning. No external object or production setting was changed.
