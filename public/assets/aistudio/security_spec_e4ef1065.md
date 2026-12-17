# Firestore Security Specification (Phase 0 — Payload-First TDD)

## 1. Data Invariants
1. **Strict PII Isolation**: Worker names, Colombian ID numbers (`documento`), and ARL PDF certificates belong strictly to the authenticated, email-verified user at `/users/{userId}/workers/{workerDocId}`, `/users/{userId}/arlFiles/{workerDocId}`, and `/users/{userId}/consultations/{consultationId}`. No other user can read, list, create, update, or delete another user's records.
2. **Ownership Integrity**: Every document's `ownerId` MUST match both `{userId}` in the path and `request.auth.uid`, and `ownerId` is immutable after creation.
3. **Referential Integrity**:
   - A consultation log in `/users/{userId}/consultations/{consultationId}` cannot be created unless its referenced `workerDocId` exists (or is created atomically in the same batch via `existsAfter`) under `/users/{userId}/workers/{workerDocId}`.
   - An ARL PDF document in `/users/{userId}/arlFiles/{workerDocId}` cannot be created unless its matching worker exists (or is created atomically in the same batch via `existsAfter`) under `/users/{userId}/workers/{workerDocId}`, and `workerDocId` must equal the path parameter.
4. **Immutable Audit Trail**: Consultation log entries cannot be modified after creation (`allow update: if false;`), and `createdAt` on all entities is bound to `request.time` and immutable.
5. **Anti-Update-Gap & Strict Keys**: Every create enforces exact `hasAll` + `hasOnly` keys and field bounds; every update validates the full incoming document via `isValidWorker(incoming(), userId)` or `isValidArlFile(incoming(), userId, workerDocId)` AND restricts modified fields via named action branches using `affectedKeys().hasOnly(...)`.
6. **Document Size Bounds**: `arlFiles` enforces `mimeType == 'application/pdf'`, `fileSize <= 550000`, and `pdfBase64.size() <= 760000` so stored ARL certificates stay safely below Firestore's 1 MiB document cap.

## 2. The "Dirty Dozen" Adversarial Payloads (Must All Return PERMISSION_DENIED)
1. **Unauthenticated Read/Write**: `request.auth == null` attempting to read or write `/users/u1/workers/doc_1037612485` or `/users/u1/arlFiles/doc_1037612485`.
2. **Cross-User PII Read**: User `u2` attempting `get` or `list` on `/users/u1/workers` or `/users/u1/arlFiles`.
3. **Unverified Email Write**: Authenticated user `u1` with `email_verified: false` attempting to create a worker or ARL file.
4. **Identity Spoofing on Create**: User `u1` creating `/users/u1/workers/doc_123` with `ownerId: "u2"`.
5. **Shadow / Ghost Field Injection**: User `u1` creating a worker or ARL file with extra field `isAdmin: true`.
6. **ID Poisoning**: User `u1` creating `/users/u1/workers/bad$id..with..spaces` or a >128 char doc ID.
7. **Resource Exhaustion (Oversized String / PDF)**: User `u1` setting `observacion` >500 chars or `pdfBase64` >760,000 chars or invalid `mimeType: "text/html"`.
8. **Invalid Enum / Value Poisoning on Update**: User `u1` updating `estado` to `"hacked"` or `pdfSize` to `-50`.
9. **Immutable Field Tampering**: User `u1` attempting to modify `ownerId`, `workerDocId`, or `createdAt` during an update.
10. **Client-Forged Timestamp**: User `u1` passing a client timestamp instead of `serverTimestamp()` (`request.time`) for `createdAt` or `updatedAt`.
11. **Orphaned Child Record**: User `u1` creating a consultation or `arlFiles` document pointing to a non-existent `workerDocId: "doc_nonexistent"`.
12. **Audit Log Tampering**: User `u1` attempting to `update` an existing document in `/users/u1/consultations/{id}`.
