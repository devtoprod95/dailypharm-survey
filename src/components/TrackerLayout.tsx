import { useEffect, useState } from "react";
import { Outlet, useLocation } from "react-router-dom";
import { getClientIp, isIpBlocked, trackBlocked, trackPageView } from "../lib/tracker";
import BlockedPage from "./BlockedPage";

/** 모든 라우트의 부모. 차단된 IP는 차단 화면만 보여주고, 그 외에는 경로가 바뀔 때마다 페이지 접근을 기록한다. */
export default function TrackerLayout() {
  const { pathname } = useLocation();
  // null = 확인 중. 확인이 끝나기 전에는 화면을 그리지 않아 차단 대상에게 내용이 잠깐 보이는 일을 막는다.
  const [blocked, setBlocked] = useState<boolean | null>(null);

  useEffect(() => {
    let alive = true;
    getClientIp()
      .then(isIpBlocked)
      .then((v) => alive && setBlocked(v));
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (blocked === null) return;
    if (blocked) trackBlocked(pathname);
    else trackPageView(pathname);
  }, [pathname, blocked]);

  if (blocked === null) return null;
  if (blocked) return <BlockedPage />;
  return <Outlet />;
}
