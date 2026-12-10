import { useEffect, useState, type ReactNode } from "react";
import { Switch } from "antd";
import { ACCESS_AUTH_EVENT, isAccessAuthed } from "../lib/accessAuth";

/**
 * 관리자 로그인 상태에서만 "삭제된 항목 보기" 토글을 제공한다.
 * isAdmin 은 관리자 로그인 여부(영구 삭제 버튼 노출용). showDeleted 는 관리자일 때만 true 가 될 수 있다. (로그아웃하면 자동으로 false)
 * 판정(삭제 여부)은 lib/softDelete 의 isDeleted 를 쓰고, 이 훅은 보여줄지 여부만 담당한다.
 */
export function useShowDeleted(): { showDeleted: boolean; toggle: ReactNode; isAdmin: boolean } {
  const [authed, setAuthed] = useState(isAccessAuthed);
  const [on, setOn] = useState(false);

  useEffect(() => {
    const sync = () => setAuthed(isAccessAuthed());
    window.addEventListener(ACCESS_AUTH_EVENT, sync);
    return () => window.removeEventListener(ACCESS_AUTH_EVENT, sync);
  }, []);

  const toggle = authed ? (
    // label 로 감싸 글씨를 눌러도 토글된다. (모바일에서 누를 영역도 넓어짐)
    <label style={{ display: "inline-flex", alignItems: "center", gap: 8, cursor: "pointer", userSelect: "none" }}>
      <Switch size="small" checked={on} onChange={setOn} />
      <span style={{ fontSize: 13, color: "#595959" }}>삭제된 항목 보기</span>
    </label>
  ) : null;

  return { showDeleted: authed && on, toggle, isAdmin: authed };
}
