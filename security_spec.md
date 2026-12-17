# Firestore Security Specification (Phase 0 — Payload-First TDD)

## 1. Data Invariants
1. **Anonymous Cross-Device Workspace Access (No Google Login Required)**:
   - Clients authenticate transparently via Firebase Anonymous Auth (`signInAnonymously(auth)`), ensuring `request.auth != null` on every Firestore read/write without requiring Google Sign-In.
   - Data is organized under `/workspaces/{workspaceId}` (with subcollections `workers`, `arlFiles`, `consultations`) so any device opening the same web link (`?espacio=<workspaceId>`) sees and updates the same lists in real time.
   - Root `/workspaces` listing is strictly forbidden (`allow list: if false;`) to prevent enumeration of private workspace IDs.
2. **Identity & Workspace Integrity**:
   - Every document under `/workspaces/{workspaceId}/...` must bind `workspaceId == {workspaceId}` (immutable after creation) and stamp the writer's authenticated UID (`updatedBy == request.auth.uid` or `createdBy == request.auth.uid`).
   - Legacy `/users/{userId}/...` collections remain strictly isolated to the verified email owner (`isVerified() && isOwner(userId)`).
3. **Referential & Atomic Integrity**:
   - Workers in `/workspaces/{workspaceId}/workers/{workerDocId}` require the parent workspace `/workspaces/{workspaceId}` to exist (or be created atomically via `existsAfter`).
   - `arlFiles` and `consultations` require their referenced `workerDocId` to exist (or be created atomically via `existsAfter`) in `/workspaces/{workspaceId}/workers/{workerDocId}`.
4. **Immutable Audit Trail**:
   - Consultation entries are append-only (`allow update: if false;`).
   - `createdAt`, `workspaceId`, and `createdBy` are immutable after creation and server-bound via `request.time`.
5. **Anti-Update-Gap & Bounded Size**:
   - Every create and update enforces strict `hasAll` + `hasOnly` keys, string `.size()` bounds, regex patterns, enums, and action-based `affectedKeys().hasOnly(...)`.
   - `arlFiles` strictly enforces `mimeType == 'application/pdf'`, `fileSize <= 550000`, and `pdfBase64.size() <= 760000`.

## 2. The "Dirty Dozen" Adversarial Payloads (Must All Return PERMISSION_DENIED)
1. **Unauthenticated Access**: `request.auth == null` attempting to read or write `/workspaces/planta_principal/workers/doc_123`.
2. **Workspace Enumeration**: Any authenticated user attempting `list` on `/workspaces`.
3. **Cross-Workspace Spoofing**: Creating `/workspaces/ws_a/workers/doc_123` with `workspaceId: "ws_b"`.
4. **Writer Identity Spoofing**: Anonymous user `anon_1` writing `updatedBy: "anon_2"` or `createdBy: "anon_2"`.
5. **Shadow / Ghost Field Injection**: Creating a workspace worker with extra field `isAdmin: true`.
6. **ID Poisoning**: Creating `/workspaces/bad$id..spaces/workers/doc_123` or >128 char IDs.
7. **Resource Exhaustion (Oversized Payload)**: Writing `observacion` >500 chars or `pdfBase64` >760,000 chars or `mimeType: "text/html"`.
8. **Value Poisoning on Update**: Updating `estado` to `"hacked"` or `pdfSize` to `-5`.
9. **Immutable Field Tampering**: Attempting to modify `workspaceId` or `createdAt` during an update.
10. **Client-Forged Timestamp**: Passing a client timestamp instead of `serverTimestamp()` (`request.time`).
11. **Orphaned Child Record**: Creating a consultation or `arlFiles` doc referencing a non-existent `workerDocId`.
12. **Audit Log Tampering**: Attempting to `update` an existing document in `/workspaces/{workspaceId}/consultations/{id}`.
