import type React from "react";
import { Navigate } from "react-router-dom";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  collection, deleteDoc, doc, getDocs, limit, orderBy, query, serverTimestamp, setDoc, where, writeBatch,
} from "firebase/firestore";
import { Button, Grid, Input, Popconfirm, Switch, Table, Tag, Typography, message } from "antd";
import type { ColumnsType } from "antd/es/table";
import { db } from "../lib/firebase";
import { ACCESS_LOG_COLLECTION, IP_SETTING_COLLECTION, getClientIp, trackAction } from "../lib/tracker";
import { getPageTitle } from "../lib/pageTitles";
import { type IpGeo, deleteIpGeo, formatIpGeo, loadIpGeos } from "../lib/ipGeo";
import { ChevronDown, ChevronUp } from "lucide-react";
import { formatDate, formatDateTime, formatTime } from "../lib/formatDate";
import { ACCESS_AUTH_EVENT, isAccessAuthed, setAccessAuthed } from "../lib/accessAuth";
import { sendAccessLogNotice } from "../lib/telegram";

const { Title, Text } = Typography;

/** "눌러서 더 볼 수 있음"을 알리는 펼침 버튼. 행 클릭과 겹쳐 두 번 토글되지 않도록 전파를 막는다. */
const detailExpandIcon =
  (label: string) =>
  ({ expanded, onExpand, record }: { expanded: boolean; onExpand: (r: any, e: React.MouseEvent<HTMLElement>) => void; record: any }) => (
    <a
      onClick={(e) => {
        e.stopPropagation();
        onExpand(record, e);
      }}
      style={{ display: "inline-flex", alignItems: "center", gap: 2, whiteSpace: "nowrap", fontSize: 12, fontWeight: 600 }}
    >
      {label}
      {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
    </a>
  );

/** 복사 버튼이 달린 텍스트. 행/카드 클릭(펼치기)과 겹치지 않게 클릭 전파를 막는다. */
const CopyText = ({ text, children, style }: { text: string; children?: React.ReactNode; style?: React.CSSProperties }) => (
  <span onClick={(e) => e.stopPropagation()}>
    <Text copyable={{ text, tooltips: ["복사", "복사됨"] }} style={style}>
      {children ?? text}
    </Text>
  </span>
);

/** 행 전체 클릭으로 펼치기 때문에, 버튼/스위치 등 컨트롤은 클릭이 행으로 전파되지 않게 감싼다. */
const stopRowClick = (node: React.ReactNode) => <div onClick={(e) => e.stopPropagation()}>{node}</div>;

const MAX_LOGS = 2000;

interface AccessLog {
  id: string;
  type: "page" | "action";
  ip: string;
  path: string;
  title: string;
  action: string;
  detail: string;
  userAgent: string;
  /** 텔레그램 요약 발송 처리 여부 (false = 발송 대기) */
  notified: boolean;
  time: Date | null;
}

interface IpGroup {
  ip: string;
  count: number;
  pageCount: number;
  actionCount: number;
  /** 텔레그램 발송 대기 중인 로그 수 */
  pendingCount: number;
  /** 텔레그램 전송 완료된 로그 수 */
  sentCount: number;
  lastAt: Date | null;
  excluded: boolean;
  /** 사이트 접근 차단 여부 */
  blocked: boolean;
  logs: AccessLog[];
}

/** 날짜(위) / 시각(아래) 두 줄로 표시 */
const fmt = (d: Date | null) =>
  d ? (
    <div style={{ lineHeight: 1.4 }}>
      <div>{formatDate(d)}</div>
      <div>{formatTime(d)}</div>
    </div>
  ) : (
    "-"
  );

function LogView() {
  // 모바일(md 미만) 여부: 레이아웃과 컬럼 구성을 바꾼다.
  const screens = Grid.useBreakpoint();
  const isMobile = !screens.md;
  const [logs, setLogs] = useState<AccessLog[]>([]);
  const [loading, setLoading] = useState(false);
  const [keyword, setKeyword] = useState("");
  // IP → 텔레그램 알림 여부 (설정 문서가 없으면 true)
  // IP → 모니터링(로그 기록) 제외 여부
  const [excluded, setExcluded] = useState<Record<string, boolean>>({});
  // IP → 사이트 접근 차단 여부
  const [blocked, setBlocked] = useState<Record<string, boolean>>({});
  const [newIp, setNewIp] = useState("");
  const [sendingIp, setSendingIp] = useState<string | null>(null);
  // 지금 이 화면을 보고 있는 내 공인 IP (조회 실패 시 "unknown")
  const [myIp, setMyIp] = useState<string>("");
  useEffect(() => {
    void getClientIp().then(setMyIp);
  }, []);
  // IP → 위치 (ip_geo 캐시 + 없는 IP만 외부 조회)
  const [geos, setGeos] = useState<Record<string, IpGeo>>({});
  const geoText = (ip: string) => formatIpGeo(geos[ip]);
  const isMine = (ip: string) => !!myIp && myIp !== "unknown" && ip === myIp;
  const myIpTag = <Tag color="purple" style={{ margin: 0 }}>내 IP</Tag>;
  const [msg, msgHolder] = message.useMessage();

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const snap = await getDocs(
        query(collection(db, ACCESS_LOG_COLLECTION), orderBy("created_at", "desc"), limit(MAX_LOGS))
      );
      const settingSnap = await getDocs(collection(db, IP_SETTING_COLLECTION));
      const nextExcluded: Record<string, boolean> = {};
      const nextBlocked : Record<string, boolean> = {};
      settingSnap.forEach((d) => {
        nextExcluded[d.id] = d.data().track === false;
        nextBlocked[d.id]  = d.data().blocked === true;
      });
      setExcluded(nextExcluded);
      setBlocked(nextBlocked);
      setLogs(
        snap.docs.map((d) => {
          const data = d.data();
          return {
            id: d.id,
            type: data.type ?? "page",
            ip: data.ip || "unknown",
            path: data.path ?? "",
            title: data.title || getPageTitle(data.path ?? ""),
            action: data.action ?? "",
            detail: data.detail ?? "",
            userAgent: data.userAgent ?? "",
            notified: data.notified === true,
            time: data.created_at?.toDate?.() ?? null,
          } as AccessLog;
        })
      );
    } catch (e) {
      console.error(e);
      alert("로그를 불러오지 못했습니다.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  /** 특정 IP의 모든 로그 삭제 (ip == X 조건으로 조회 후 500건씩 배치 삭제) */
  const removeLogsOf = async (ip: string) => {
    for (;;) {
        const snap = await getDocs(
          query(collection(db, ACCESS_LOG_COLLECTION), where("ip", "==", ip), limit(500))
        );
        if (snap.empty) break;
        const batch = writeBatch(db);
        snap.docs.forEach((d) => batch.delete(d.ref));
        await batch.commit();
        if (snap.size < 500) break;
    }
  };

  const deleteIpLogs = async (ip: string) => {
    try {
      await removeLogsOf(ip);
      trackAction("IP 로그 삭제", ip);
      msg.success(`${ip} 로그를 삭제했습니다.`);
      await load();
    } catch (e) {
      console.error(e);
      msg.error("삭제에 실패했습니다.");
    }
  };

  /** IP 삭제: 로그 + 알림/모니터링 제외 설정을 모두 삭제해 목록에서 제거한다. */
  const deleteIp = async (ip: string) => {
    try {
      await removeLogsOf(ip);
      await deleteDoc(doc(db, IP_SETTING_COLLECTION, ip));
      await deleteIpGeo(ip).catch(() => undefined); // 위치 캐시도 정리 (실패해도 무시)
      trackAction("IP 삭제", ip);
      msg.success(`${ip} 를 삭제했습니다.`);
      await load();
    } catch (e) {
      console.error(e);
      msg.error("IP 삭제에 실패했습니다.");
    }
  };

  /** 특정 IP의 텔레그램 전송 완료(notified == true) 로그만 삭제. 대기 로그는 유지 */
  const deleteSentLogsOf = async (ip: string) => {
    try {
      let total = 0;
      for (;;) {
        const snap = await getDocs(
          query(
            collection(db, ACCESS_LOG_COLLECTION),
            where("ip", "==", ip),
            where("notified", "==", true),
            limit(500)
          )
        );
        if (snap.empty) break;
        const batch = writeBatch(db);
        snap.docs.forEach((d) => batch.delete(d.ref));
        await batch.commit();
        total += snap.size;
        if (snap.size < 500) break;
      }
      trackAction("전송된 로그 삭제", `${ip} ${total}건`);
      msg.success(`${ip} 전송된 로그 ${total}건을 삭제했습니다.`);
      await load();
    } catch (e) {
      console.error(e);
      msg.error("삭제에 실패했습니다.");
    }
  };

  /** 특정 IP의 대기(notified == false) 로그를 텔레그램으로 전송하고 전송됨으로 표시 */
  const sendIpLogs = async (ip: string) => {
    const pending = logs.filter((l) => l.ip === ip && !l.notified);
    if (pending.length === 0) {
      msg.info("전송할 대기 로그가 없습니다.");
      return;
    }
    setSendingIp(ip);
    try {
      await sendAccessLogNotice(ip, pending, geoText(ip));
      // 전송 성공 후에만 전송됨 표시 (500건 제한 배치)
      for (let i = 0; i < pending.length; i += 500) {
        const batch = writeBatch(db);
        pending.slice(i, i + 500).forEach((l) =>
          batch.update(doc(db, ACCESS_LOG_COLLECTION, l.id), { notified: true })
        );
        await batch.commit();
      }
      trackAction("텔레그램 수동 전송", `${ip} ${pending.length}건`);
      msg.success(`${ip} 로그 ${pending.length}건을 텔레그램으로 전송했습니다.`);
      await load();
    } catch (e) {
      console.error(e);
      msg.error(e instanceof Error ? e.message : "텔레그램 전송에 실패했습니다.");
    } finally {
      setSendingIp(null);
    }
  };

  /** 로그 1건 삭제 */
  const deleteLog = async (id: string) => {
    try {
      await deleteDoc(doc(db, ACCESS_LOG_COLLECTION, id));
      trackAction("로그 1건 삭제");
      setLogs((prev) => prev.filter((l) => l.id !== id));
    } catch (e) {
      console.error(e);
      msg.error("삭제에 실패했습니다.");
    }
  };

  /** IP를 모니터링(로그 기록)에서 제외/해제 */
  const updateExcluded = async (ip: string, isExcluded: boolean) => {
    const prev = excluded[ip];
    setExcluded((s) => ({ ...s, [ip]: isExcluded }));
    try {
      await setDoc(
        doc(db, IP_SETTING_COLLECTION, ip),
        { track: !isExcluded, updated_at: serverTimestamp() },
        { merge: true }
      );
      trackAction(isExcluded ? "모니터링 제외 설정" : "모니터링 제외 해제", ip);
      msg.success(`${ip} 모니터링 ${isExcluded ? "제외됨 (이후 기록 안 함)" : "제외 해제"}`);
    } catch (e) {
      console.error(e);
      setExcluded((s) => ({ ...s, [ip]: prev ?? false }));
      msg.error("설정 저장에 실패했습니다.");
    }
  };

  /** IP의 사이트 접근을 차단/해제 (tracker_ip_settings 문서의 blocked 필드) */
  const updateBlocked = async (ip: string, isBlocked: boolean) => {
    if (isBlocked && ip === (await getClientIp()) && !window.confirm("현재 접속 중인 내 IP입니다. 차단하면 이 IP에서는 관리자 화면도 열 수 없습니다. 계속할까요?")) {
      return;
    }
    const prev = blocked[ip];
    setBlocked((s) => ({ ...s, [ip]: isBlocked }));
    try {
      await setDoc(
        doc(db, IP_SETTING_COLLECTION, ip),
        { blocked: isBlocked, updated_at: serverTimestamp() },
        { merge: true }
      );
      trackAction(isBlocked ? "IP 접근 차단" : "IP 접근 차단 해제", ip);
      msg.success(`${ip} 접근 ${isBlocked ? "차단됨" : "차단 해제"}`);
    } catch (e) {
      console.error(e);
      setBlocked((s) => ({ ...s, [ip]: prev ?? false }));
      msg.error("설정 저장에 실패했습니다.");
    }
  };

  const addIpSetting = async () => {
    const ip = newIp.trim();
    if (!ip || ip.includes("/")) {
      msg.warning("올바른 IP를 입력하세요.");
      return;
    }
    await updateExcluded(ip, true); // 미리 등록하는 IP는 모니터링 제외가 목적
    setNewIp("");
  };

  /** 현재 접속 중인 내 IP를 알림 OFF 로 등록 */
  const addMyIp = async () => {
    const ip = await getClientIp();
    if (!ip || ip === "unknown") {
      msg.error("내 IP를 확인하지 못했습니다. (광고 차단기 등으로 조회가 막혔을 수 있습니다)");
      return;
    }
    await updateExcluded(ip, true);
  };

  const groups = useMemo<IpGroup[]>(() => {
    const map = new Map<string, IpGroup>();
    for (const log of logs) {
      let g = map.get(log.ip);
      if (!g) {
        g = { ip: log.ip, count: 0, pageCount: 0, actionCount: 0, pendingCount: 0, sentCount: 0, lastAt: log.time, excluded: false, blocked: false, logs: [] };
        map.set(log.ip, g);
      }
      g.count++;
      if (log.type === "page") g.pageCount++;
      else g.actionCount++;
      if (log.notified) g.sentCount++;
      else g.pendingCount++;
      g.logs.push(log); // logs 는 최신순이므로 그대로 최신순 유지
    }
    // 로그는 없지만 설정만 있는 IP도 목록에 포함
    for (const ip of [...Object.keys(excluded), ...Object.keys(blocked)]) {
      if (!map.has(ip)) {
        map.set(ip, { ip, count: 0, pageCount: 0, actionCount: 0, pendingCount: 0, sentCount: 0, lastAt: null, excluded: false, blocked: false, logs: [] });
      }
    }
    for (const g of map.values()) {
      g.excluded = excluded[g.ip] ?? false;
      g.blocked  = blocked[g.ip] ?? false;
    }
    const k = keyword.trim().toLowerCase();
    return [...map.values()].filter((g) => !k || g.ip.toLowerCase().includes(k));
  }, [logs, excluded, blocked, keyword]);

  // 텔레그램 전송/삭제 버튼 묶음. PC 표의 관리 컬럼과 모바일 펼침 영역이 같이 쓴다.
  const renderGroupActions = (g: IpGroup) => (
    <div
      style={
        isMobile
          ? { display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }
          : { display: "flex", flexDirection: "column", gap: 6, minWidth: 120 }
      }
    >
        <Button
          block
          size="small"
          type="primary"
          loading={sendingIp === g.ip}
          disabled={g.pendingCount === 0 || sendingIp !== null}
          onClick={() => sendIpLogs(g.ip)}
        >
          텔레그램 전송
        </Button>
        <Popconfirm
          title={`${g.ip} 전송된 로그 ${g.sentCount}건을 삭제할까요?`}
          description="텔레그램 전송이 끝난 로그만 삭제합니다. 대기 중인 로그는 유지됩니다."
          okText="삭제"
          cancelText="취소"
          okButtonProps={{ danger: true }}
          onConfirm={() => deleteSentLogsOf(g.ip)}
          disabled={g.sentCount === 0}
        >
          <Button block size="small" danger disabled={g.sentCount === 0}>
            전송됨 삭제
          </Button>
        </Popconfirm>
        <Popconfirm
          title={`${g.ip} 로그 ${g.count}건을 모두 삭제할까요?`}
          description="삭제 후 복구할 수 없습니다. (제외 설정은 유지됩니다)"
          okText="삭제"
          cancelText="취소"
          okButtonProps={{ danger: true }}
          onConfirm={() => deleteIpLogs(g.ip)}
          disabled={g.count === 0}
        >
          <Button block size="small" danger disabled={g.count === 0}>
            로그 삭제
          </Button>
        </Popconfirm>
        <Popconfirm
          title={`${g.ip} 를 삭제할까요?`}
          description="로그와 모니터링 제외 설정이 모두 삭제되어 목록에서 사라집니다. 복구할 수 없습니다."
          okText="삭제"
          cancelText="취소"
          okButtonProps={{ danger: true }}
          onConfirm={() => deleteIp(g.ip)}
        >
          <Button block size="small" type="primary" danger>
            IP 삭제
          </Button>
        </Popconfirm>
        </div>
  );

  // 목록 IP + 내 IP 의 위치를 불러온다. 목록이 바뀌어 새 IP가 생겼을 때만 다시 돈다.
  const ipKey = useMemo(() => [...new Set([...groups.map((g) => g.ip), myIp])].sort().join(","), [groups, myIp]);
  useEffect(() => {
    if (!ipKey) return;
    let cancelled = false;
    void loadIpGeos(ipKey.split(","), (next) => !cancelled && setGeos(next), () => cancelled);
    return () => {
      cancelled = true;
    };
  }, [ipKey]);

  const columns: ColumnsType<IpGroup> = [
    {
      title: "IP",
      dataIndex: "ip",
      key: "ip",
      render: (ip: string) => (
        <div>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6, whiteSpace: "nowrap" }}>
            <CopyText text={ip} />
            {isMine(ip) && myIpTag}
          </span>
          {geoText(ip) && (
            <div style={{ whiteSpace: "nowrap" }}>
              <CopyText text={geoText(ip)} style={{ fontSize: 12, color: "#8c8c8c" }}>📍 {geoText(ip)}</CopyText>
            </div>
          )}
        </div>
      ),
    },
    {
      title: "모니터링 제외",
      key: "excluded",
      render: (_, g) =>
        stopRowClick(
          <Switch
            checked={g.excluded}
            checkedChildren="제외"
            unCheckedChildren="포함"
            onChange={(v) => updateExcluded(g.ip, v)}
          />
        ),
      filters: [
        { text: "제외", value: true },
        { text: "포함", value: false },
      ],
      onFilter: (v, g) => g.excluded === v,
    },
    {
      title: "접근 차단",
      key: "blocked",
      render: (_, g) =>
        stopRowClick(
          <Switch
            checked={g.blocked}
            checkedChildren="차단"
            unCheckedChildren="허용"
            onChange={(v) => updateBlocked(g.ip, v)}
          />
        ),
      filters: [
        { text: "차단", value: true },
        { text: "허용", value: false },
      ],
      onFilter: (v, g) => g.blocked === v,
    },
    { title: "전체", dataIndex: "count", key: "count", sorter: (a, b) => a.count - b.count },
    { title: "페이지", dataIndex: "pageCount", key: "pageCount" },
    { title: "활동", dataIndex: "actionCount", key: "actionCount" },
    {
      title: "텔레그램",
      key: "pending",
      render: (_, g) =>
        g.count === 0 ? (
          "-"
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 4, alignItems: "flex-start" }}>
            {g.pendingCount > 0 && <Tag color="red">대기 {g.pendingCount}건</Tag>}
            {g.sentCount > 0 && <Tag color="green">전송됨 {g.sentCount}건</Tag>}
          </div>
        ),
      sorter: (a, b) => a.pendingCount - b.pendingCount,
    },
    {
      title: "마지막 접속",
      key: "lastAt",
      render: (_, g) => fmt(g.lastAt),
      sorter: (a, b) => (a.lastAt?.getTime() ?? 0) - (b.lastAt?.getTime() ?? 0),
      defaultSortOrder: "descend",
    },
    {
      title: "관리",
      key: "actions",
      fixed: "right" as const,
      render: (_, g) => stopRowClick(renderGroupActions(g)),
    },
  ];

  const logColumns: ColumnsType<AccessLog> = [
    { title: "시간", key: "time", width: 180, render: (_, l) => fmt(l.time) },
    {
      title: "구분",
      key: "type",
      width: 90,
      render: (_, l) =>
        l.type === "page" ? <Tag color="blue">페이지</Tag> : <Tag color="orange">활동</Tag>,
    },
    { title: "페이지", dataIndex: "title", key: "title" },
    {
      title: "활동/상세",
      key: "action",
      render: (_, l) => [l.action, l.detail].filter(Boolean).join(" - ") || "-",
    },
    {
      title: "텔레그램",
      key: "notified",
      width: 100,
      render: (_, l) =>
        l.notified ? <Tag color="green">전송됨</Tag> : <Tag color="red">대기</Tag>,
      filters: [
        { text: "전송됨", value: true },
        { text: "대기", value: false },
      ],
      onFilter: (v, l) => l.notified === v,
    },
    {
      title: "",
      key: "del",
      width: 70,
      render: (_, l) =>
        stopRowClick(
          <Popconfirm title="이 기록을 삭제할까요?" okText="삭제" cancelText="취소" onConfirm={() => deleteLog(l.id)}>
            <Button size="small" type="text" danger>
              삭제
            </Button>
          </Popconfirm>
        ),
    },
  ];

  // 모바일에서는 보조 집계 컬럼(페이지/활동)을 숨겨 가로 공간을 확보한다.
  // 모바일 카드 목록 상태: 펼친 IP, IP별로 보여줄 로그 수, 보여줄 IP 수
  const [openIps, setOpenIps] = useState<Set<string>>(new Set());
  const [logLimit, setLogLimit] = useState<Record<string, number>>({});
  const [groupLimit, setGroupLimit] = useState(20);
  const toggleIp = (ip: string) =>
    setOpenIps((prev) => {
      const next = new Set(prev);
      if (next.has(ip)) next.delete(ip);
      else next.add(ip);
      return next;
    });

  /** 모바일용 한 줄 시각: 00년00월00일 시:분:초 */
  const fmtShort = (d: Date | null) => formatDateTime(d);

  const renderMobileList = () => (
    <div style={{ display: "flex", flexDirection: "column", gap: 12, opacity: loading ? 0.5 : 1 }}>
      {groups.length === 0 && !loading && (
        <Text type="secondary" style={{ textAlign: "center", padding: "24px 0" }}>기록이 없습니다.</Text>
      )}
      {[...groups]
        .sort((a, b) => (b.lastAt?.getTime() ?? 0) - (a.lastAt?.getTime() ?? 0))
        .slice(0, groupLimit)
        .map((g) => {
          const open = openIps.has(g.ip);
          const shown = logLimit[g.ip] ?? 10;
          return (
            <div
              key={g.ip}
              style={{
                border: `1px solid ${g.blocked ? "#ffa39e" : "#e5e7eb"}`,
                background: g.blocked ? "#fff2f0" : "#fff",
                borderRadius: 12,
                padding: 14,
              }}
            >
              {/* 이 영역(IP, 요약 태그)을 눌러도 펼쳐진다. 스위치만 전파를 막는다. */}
              <div onClick={() => toggleIp(g.ip)} style={{ cursor: "pointer" }}>
              {/* IP + 접근 차단 */}
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
                    <CopyText text={g.ip} style={{ fontWeight: 700, fontSize: 16, wordBreak: "break-all" }} />
                    {isMine(g.ip) && myIpTag}
                  </div>
                  {geoText(g.ip) && (
                    <div style={{ marginTop: 2 }}>
                      <CopyText text={geoText(g.ip)} style={{ fontSize: 12, color: "#595959", wordBreak: "keep-all" }}>📍 {geoText(g.ip)}</CopyText>
                    </div>
                  )}
                  <div style={{ fontSize: 12, color: "#8c8c8c", marginTop: 2 }}>마지막 접속 {fmtShort(g.lastAt)}</div>
                </div>
                <div style={{ textAlign: "center", flexShrink: 0 }} onClick={(e) => e.stopPropagation()}>
                  <div style={{ fontSize: 11, color: "#595959", marginBottom: 4 }}>사이트 접근</div>
                  <Switch
                    checked={g.blocked}
                    checkedChildren="차단"
                    unCheckedChildren="허용"
                    onChange={(v) => updateBlocked(g.ip, v)}
                  />
                </div>
              </div>

              {/* 요약 태그 */}
              <div style={{ display: "flex", flexWrap: "wrap", gap: 4, margin: "10px 0" }}>
                <Tag style={{ margin: 0 }}>전체 {g.count}건</Tag>
                <Tag color="blue" style={{ margin: 0 }}>페이지 {g.pageCount}</Tag>
                <Tag color="orange" style={{ margin: 0 }}>활동 {g.actionCount}</Tag>
                {g.pendingCount > 0 && <Tag color="red" style={{ margin: 0 }}>텔레그램 대기 {g.pendingCount}</Tag>}
                {g.sentCount > 0 && <Tag color="green" style={{ margin: 0 }}>전송됨 {g.sentCount}</Tag>}
                {g.excluded && <Tag style={{ margin: 0 }}>모니터링 제외</Tag>}
              </div>
              </div>

              {/* 상세 펼치기 */}
              <Button
                block
                type={open ? "default" : "primary"}
                ghost={!open}
                icon={open ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                onClick={() => toggleIp(g.ip)}
              >
                {open ? "상세 접기" : `접속·활동 상세 보기 (${g.count})`}
              </Button>

              {open && (
                <div style={{ marginTop: 12 }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 10 }}>
                    <div>
                      <Text>모니터링 제외</Text>
                      <div style={{ fontSize: 11, color: "#8c8c8c" }}>켜면 이 IP의 방문 기록을 남기지 않음</div>
                    </div>
                    <Switch
                      checked={g.excluded}
                      checkedChildren="제외"
                      unCheckedChildren="포함"
                      onChange={(v) => updateExcluded(g.ip, v)}
                    />
                  </div>
                  {renderGroupActions(g)}

                  <div style={{ marginTop: 14, display: "flex", flexDirection: "column", gap: 8 }}>
                    {g.logs.length === 0 && <Text type="secondary">기록이 없습니다.</Text>}
                    {g.logs.slice(0, shown).map((l) => (
                      <div key={l.id} style={{ background: "#fafafa", borderRadius: 8, padding: "8px 10px" }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                          {l.type === "page" ? <Tag color="blue" style={{ margin: 0 }}>페이지</Tag> : <Tag color="orange" style={{ margin: 0 }}>활동</Tag>}
                          {l.notified ? <Tag color="green" style={{ margin: 0 }}>전송됨</Tag> : <Tag color="red" style={{ margin: 0 }}>대기</Tag>}
                          <span style={{ fontSize: 12, color: "#8c8c8c", marginLeft: "auto" }}>{fmtShort(l.time)}</span>
                        </div>
                        <div style={{ marginTop: 6, fontWeight: 600, wordBreak: "break-all" }}>{l.title}</div>
                        {(l.action || l.detail) && (
                          <div style={{ fontSize: 13, color: "#595959", wordBreak: "break-all" }}>
                            {[l.action, l.detail].filter(Boolean).join(" - ")}
                          </div>
                        )}
                        <div style={{ display: "flex", alignItems: "flex-start", gap: 8, marginTop: 4 }}>
                          <div style={{ flex: 1, minWidth: 0, fontSize: 11, color: "#8c8c8c", wordBreak: "break-all", lineHeight: 1.4 }}>
                            {l.userAgent}
                          </div>
                          <Popconfirm title="이 기록을 삭제할까요?" okText="삭제" cancelText="취소" onConfirm={() => deleteLog(l.id)}>
                            <Button size="small" type="text" danger>삭제</Button>
                          </Popconfirm>
                        </div>
                      </div>
                    ))}
                    {g.logs.length > shown && (
                      <Button block onClick={() => setLogLimit((m) => ({ ...m, [g.ip]: shown + 20 }))}>
                        기록 더 보기 ({g.logs.length - shown}건 남음)
                      </Button>
                    )}
                  </div>
                </div>
              )}
            </div>
          );
        })}
      {groups.length > groupLimit && (
        <Button block size="large" onClick={() => setGroupLimit((n) => n + 20)}>
          IP 더 보기 ({groups.length - groupLimit}개 남음)
        </Button>
      )}
    </div>
  );

  return (
    <div style={{ padding: isMobile ? "16px 12px" : "40px 20px", maxWidth: 1100, margin: "0 auto" }}>
      {msgHolder}
      <Title level={isMobile ? 4 : 3} style={{ marginTop: 0 }}>
        방문자 모니터링 (IP별 접근/활동)
      </Title>
      <Text type="secondary" style={{ fontSize: isMobile ? 12 : 14 }}>
        최근 {MAX_LOGS}건 기준 · 제외: / , /landing/view/* (랜딩 상세 전체) · 📍 위치는 IP 기반 추정
      </Text>
      <div style={{ fontSize: isMobile ? 12 : 13, color: "#1677ff", marginTop: 4 }}>
        {isMobile ? "▼ '상세 보기' 버튼을 누르면 접속·활동 기록을 볼 수 있습니다." : "▼ IP 행을 누르면 접속·활동 상세 기록을 볼 수 있습니다."}
      </div>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          flexWrap: "wrap",
          gap: 8,
          marginTop: 12,
          padding: "10px 14px",
          background: "#f9f0ff",
          border: "1px solid #d3adf7",
          borderRadius: 8,
        }}
      >
        <Text strong>현재 접속 IP</Text>
        <Text copyable={!!myIp && myIp !== "unknown"} style={{ fontSize: 15, fontWeight: 700 }}>
          {myIp === "" ? "확인 중..." : myIp === "unknown" ? "확인 실패 (광고 차단기 등으로 조회가 막혔을 수 있습니다)" : myIp}
        </Text>
        {geoText(myIp) && <CopyText text={geoText(myIp)} style={{ color: "#595959" }}>📍 {geoText(myIp)}</CopyText>}
        {isMine(myIp) && !groups.some((g) => g.ip === myIp) && (
          <Text type="secondary" style={{ fontSize: 12 }}>(아직 목록에 기록 없음)</Text>
        )}
      </div>

      {isMobile ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 8, margin: "14px 0" }}>
          <Input allowClear size="large" placeholder="IP 검색" value={keyword} onChange={(e) => setKeyword(e.target.value)} />
          <div style={{ display: "flex", gap: 8 }}>
            <Button block onClick={load} loading={loading}>새로고침</Button>
            <Button block danger onClick={() => setAccessAuthed(false)}>로그아웃</Button>
          </div>
          <Input
            size="large"
            placeholder="IP 직접 추가 (제외로 등록)"
            value={newIp}
            onChange={(e) => setNewIp(e.target.value)}
            onPressEnter={addIpSetting}
          />
          <div style={{ display: "flex", gap: 8 }}>
            <Button block onClick={addIpSetting}>추가</Button>
            <Button block onClick={addMyIp}>내 IP 제외 등록</Button>
          </div>
        </div>
      ) : (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, margin: "16px 0" }}>
          <div style={{ display: "flex", gap: 8 }}>
            <Input
              allowClear
              placeholder="IP 검색"
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              style={{ flex: 1, minWidth: 0, maxWidth: 260 }}
            />
            <Button onClick={load} loading={loading}>새로고침</Button>
            <Button danger onClick={() => setAccessAuthed(false)}>로그아웃</Button>
          </div>
          <div style={{ display: "flex", gap: 8, marginLeft: "auto" }}>
            <Input
              placeholder="IP 직접 추가 (제외로 등록)"
              value={newIp}
              onChange={(e) => setNewIp(e.target.value)}
              onPressEnter={addIpSetting}
              style={{ flex: 1, minWidth: 0, maxWidth: 260 }}
            />
            <Button onClick={addIpSetting}>추가</Button>
            <Button onClick={addMyIp}>내 IP 제외 등록</Button>
          </div>
        </div>
      )}

      {isMobile ? renderMobileList() : (
      <Table<IpGroup>
        rowKey="ip"
        size={isMobile ? "small" : "middle"}
        loading={loading}
        columns={columns}
        dataSource={groups}
        scroll={{ x: "max-content" }}
        pagination={{ pageSize: 20, simple: isMobile, showSizeChanger: false }}
        onRow={() => ({ style: { cursor: "pointer" } })}
        expandable={{
          expandRowByClick: true,
          expandIcon: detailExpandIcon("상세"),
          columnTitle: "상세",
          columnWidth: 72,
          expandedRowRender: (g) => (
            <>
            <Table<AccessLog>
              rowKey="id"
              size="small"
              columns={logColumns}
              onRow={() => ({ style: { cursor: "pointer" } })}
              dataSource={g.logs}
              scroll={{ x: "max-content" }}
              pagination={{ pageSize: 10, simple: isMobile, showSizeChanger: false }}
              expandable={{
                expandRowByClick: true,
                expandIcon: detailExpandIcon("기기"),
                columnTitle: "기기정보",
                columnWidth: 72,
                expandedRowRender: (l) => (
                  <Text type="secondary" style={{ wordBreak: "break-all" }}>
                    {l.userAgent}
                  </Text>
                ),
              }}
            />
            </>
          ),
        }}
      />
      )}
    </div>
  );
}

export default function AccessLogPage() {
  const [authed, setAuthed] = useState(isAccessAuthed);
  useEffect(() => {
    const sync = () => setAuthed(isAccessAuthed());
    window.addEventListener(ACCESS_AUTH_EVENT, sync);
    return () => window.removeEventListener(ACCESS_AUTH_EVENT, sync);
  }, []);
  return authed ? <LogView /> : <Navigate to="/admin-login" replace />;
}
