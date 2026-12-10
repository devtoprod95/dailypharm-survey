// ─── 소프트 삭제 ─────────────────────────────────────────────
// 문서를 지우지 않고 deleted_at(서버 시간)만 채운다. 삭제 여부 판정은 이 파일의 isDeleted 한 곳만 사용한다.
// 기존 문서에는 deleted_at 필드가 없으므로 Firestore where 가 아니라 클라이언트에서 거른다.

import { deleteField, serverTimestamp, updateDoc, type DocumentReference } from "firebase/firestore";

export const DELETED_AT_FIELD = "deleted_at";

/** 삭제 처리된 문서인지 (deleted_at 이 채워져 있으면 true) */
export function isDeleted(data: object | undefined | null): boolean {
  return !!(data as Record<string, unknown> | undefined | null)?.[DELETED_AT_FIELD];
}

/** 소프트 삭제된 문서를 복구한다. (deleted_at 필드를 지워 삭제 전 상태로 되돌림) */
export function restoreDeleted(ref: DocumentReference): Promise<void> {
  return updateDoc(ref, { [DELETED_AT_FIELD]: deleteField() });
}

/** 문서를 소프트 삭제 처리한다. */
export function softDelete(ref: DocumentReference): Promise<void> {
  return updateDoc(ref, { [DELETED_AT_FIELD]: serverTimestamp() });
}
