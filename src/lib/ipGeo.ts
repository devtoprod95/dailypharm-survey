// ─── IP 위치(지오로케이션) 조회 + 캐시 ─────────────────────────
// 원본: 외부 서비스 ipinfo.io(IP → 좌표/우편번호) + OpenStreetMap Nominatim(좌표 → 시/구/동).
// 저장: Firestore ip_geo/{IP} 는 위 조회 결과의 캐시다. 같은 IP는 다시 조회하지 않고 이 문서를 읽는다.
//       IP 에서 언제든 다시 계산할 수 있으므로 문서를 지우면 다음 조회 때 새로 만든다.
// 조회는 관리자가 방문자 모니터링 화면을 볼 때만 일어난다. (방문자 접속 시에는 조회하지 않음)
// 정확도: IP 위치는 "추정"이다. 통신사 장비 위치로 잡히는 경우가 많고, 모바일 데이터는 특히 부정확하다.

import { collection, deleteDoc, doc, getDocs, serverTimestamp, setDoc } from "firebase/firestore";
import { db } from "./firebase";

export const IP_GEO_COLLECTION = "ip_geo";

/** 선택: ipinfo.io 토큰. 없어도 동작하지만 무료 비인증 한도가 더 낮다. */
const IPINFO_TOKEN = import.meta.env.VITE_IPINFO_TOKEN as string | undefined;

export interface IpGeo {
  country: string;
  /** 시/도 (예: 서울특별시) */
  city: string;
  /** 구/군 (예: 송파구). 정밀 좌표가 없으면 빈 값 */
  district: string;
  /** 동/읍/면 (예: 잠실3동). 정밀 좌표가 없으면 빈 값 */
  dong: string;
  lat: number | null;
  lng: number | null;
  postal: string;
  /** false 면 도시 중심 기본 좌표라 구/동을 믿을 수 없어 시 단위까지만 표시 */
  precise: boolean;
}

/**
 * ipinfo 가 도시 단위까지만 알 때 돌려주는 도시 중심 기본 좌표.
 * 이 좌표로 역지오코딩하면 엉뚱한 동(예: 서울 = 중구 태평로)이 나오므로 시 단위로만 표시한다.
 */
const CITY_CENTROIDS = new Set<string>([
  "37.5660,126.9784", // 서울
]);

/** 사설/예약 IP 는 외부 조회 대상이 아니다. */
function isLookupable(ip: string): boolean {
  if (!ip || ip === "unknown") return false;
  return !/^(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1|fc|fd|fe80)/i.test(ip);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 외부 서비스로 1건 조회. 실패하면 null (캐시에 저장하지 않아 다음에 다시 시도) */
async function lookup(ip: string): Promise<IpGeo | null> {
  try {
    const res = await fetch(`https://ipinfo.io/${encodeURIComponent(ip)}/json${IPINFO_TOKEN ? `?token=${IPINFO_TOKEN}` : ""}`);
    if (!res.ok) return null;
    const info = await res.json();
    if (info.bogon) return null;

    const [lat, lng] = typeof info.loc === "string" ? info.loc.split(",").map(Number) : [NaN, NaN];
    const hasLoc = Number.isFinite(lat) && Number.isFinite(lng);
    const geo: IpGeo = {
      country: info.country ?? "",
      city: info.city ?? info.region ?? "",
      district: "",
      dong: "",
      lat: hasLoc ? lat : null,
      lng: hasLoc ? lng : null,
      postal: info.postal ?? "",
      precise: hasLoc && !CITY_CENTROIDS.has(info.loc),
    };

    // 좌표 → 한글 행정구역 (Nominatim: 초당 1건 제한)
    if (hasLoc) {
      const r = await fetch(
        `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lng}&zoom=16&accept-language=ko`
      );
      if (r.ok) {
        const a = (await r.json()).address ?? {};
        geo.country = a.country ?? geo.country;
        geo.city = a.city ?? a.province ?? a.state ?? geo.city;
        if (geo.precise) {
          geo.district = a.borough ?? a.county ?? a.city_district ?? a.town ?? "";
          geo.dong = a.suburb ?? a.quarter ?? a.neighbourhood ?? a.village ?? "";
        }
      }
      await sleep(1100);
    }
    return geo;
  } catch {
    return null;
  }
}

/**
 * IP 목록의 위치를 돌려준다. ip_geo 에 있으면 그대로 쓰고, 없는 IP만 외부 조회 후 저장한다.
 * 외부 조회는 1건씩 순서대로 하며, 끝날 때마다 onUpdate 로 지금까지의 결과를 알려준다.
 */
export async function loadIpGeos(
  ips: string[],
  onUpdate: (geos: Record<string, IpGeo>) => void,
  isCancelled: () => boolean = () => false
): Promise<void> {
  const geos: Record<string, IpGeo> = {};
  try {
    const snap = await getDocs(collection(db, IP_GEO_COLLECTION));
    snap.forEach((d) => {
      geos[d.id] = d.data() as IpGeo;
    });
  } catch (e) {
    console.warn("[ipGeo] 캐시 조회 실패:", e);
  }
  onUpdate({ ...geos });

  const missing = [...new Set(ips)].filter((ip) => isLookupable(ip) && !geos[ip]);
  for (const ip of missing) {
    if (isCancelled()) return;
    const geo = await lookup(ip);
    if (!geo) continue;
    geos[ip] = geo;
    onUpdate({ ...geos });
    try {
      await setDoc(doc(db, IP_GEO_COLLECTION, ip), { ...geo, looked_up_at: serverTimestamp() });
    } catch (e) {
      console.warn("[ipGeo] 캐시 저장 실패:", e);
    }
  }
}

/** 캐시 삭제 (IP 삭제 시 함께 정리) */
export function deleteIpGeo(ip: string): Promise<void> {
  return deleteDoc(doc(db, IP_GEO_COLLECTION, ip));
}

/** 화면 표시용: "서울특별시 송파구 잠실3동" / 정밀 좌표가 없으면 "서울특별시 (시 단위)" */
export function formatIpGeo(g: IpGeo | undefined): string {
  if (!g) return "";
  const place = g.precise
    ? [g.city, g.district, g.dong].filter(Boolean).join(" ")
    : `${g.city || g.country} (시 단위)`;
  const foreign = g.country && g.country !== "대한민국" && g.country !== "KR" ? `${g.country} ` : "";
  return foreign + place;
}
