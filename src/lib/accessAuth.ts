import { trackAction } from "./tracker";

// 접근 로그 관리 권한(비밀번호 통과 여부). 세션 동안만 유지된다.
const AUTH_KEY = "access_log_auth";
export const ACCESS_AUTH_EVENT = "access-auth-change";

export function isAccessAuthed(): boolean {
  return sessionStorage.getItem(AUTH_KEY) === "1";
}

export function setAccessAuthed(value: boolean): void {
  // 관리자 로그인 성공/로그아웃은 모든 호출 경로(헤더, 모니터링 화면, 로그인 화면)에서 여기서만 기록한다.
  if (value !== isAccessAuthed()) trackAction(value ? "관리자 로그인 성공" : "관리자 로그아웃");
  if (value) sessionStorage.setItem(AUTH_KEY, "1");
  else sessionStorage.removeItem(AUTH_KEY);
  window.dispatchEvent(new Event(ACCESS_AUTH_EVENT));
}
