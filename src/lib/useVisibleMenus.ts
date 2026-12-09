import { useEffect, useState } from "react";
import { PAGE_LIST, type PageConfig } from "../config/pages";
import { ACCESS_AUTH_EVENT, isAccessAuthed } from "./accessAuth";

/** 헤더(PC)와 하단 탭(모바일)이 같이 쓰는 메뉴 목록과 관리자 로그인 여부. 노출 규칙은 여기 한 곳에만 둔다. */
export function useVisibleMenus(): { menus: PageConfig[]; authed: boolean } {
  const [authed, setAuthed] = useState(isAccessAuthed());

  useEffect(() => {
    const sync = () => setAuthed(isAccessAuthed());
    window.addEventListener(ACCESS_AUTH_EVENT, sync);
    return () => window.removeEventListener(ACCESS_AUTH_EVENT, sync);
  }, []);

  const menus = PAGE_LIST.filter(
    (page) =>
      page.showInHeader &&
      (!page.devOnly || import.meta.env.DEV) &&
      (!page.requiresAuth || authed) &&
      !(page.hideWhenAuth && authed)
  );
  return { menus, authed };
}
