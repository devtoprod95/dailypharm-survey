import { useEffect, useState, useCallback, useRef } from "react";
import { trackAction } from "../lib/tracker";
import { useSearchParams } from "react-router-dom";
import { db } from "../lib/firebase";
import { isDeleted, softDelete, restoreDeleted } from "../lib/softDelete";
import { useShowDeleted } from "../components/ShowDeletedToggle";
import { formatDateTime } from "../lib/formatDate";
import { useIsMobile } from "../lib/useIsMobile";
import {
  collection, getDocs, doc, query, orderBy, deleteDoc,
} from "firebase/firestore";
import { Table, Button, Space, Typography, Card, App, ConfigProvider, Input, Select, Popconfirm, Tag, Checkbox } from "antd";
import { Download, RefreshCw, Search, ChevronLeft, ChevronRight, Trash2, Undo2 } from "lucide-react";
import type { ColumnsType } from "antd/es/table";

const { Title, Text } = Typography;
const { Option } = Select;

const PAGE_SIZE = 10;
const PRIORITY_KEYS = ["성함", "연락처", "약국명"];
const EXCLUDED_KEYS = ["id", "created_at", "target"];

interface SurveyData {
  id: string;
  target?: string;
  created_at: any;
  [key: string]: any;
}

interface SurveyListData {
  id: string;
  title?: string;
  name: string;
  page_type?: string;
  questions?: { title: string; type: string; options?: { text: string; order: number }[] }[];
  created_at?: any;
}

// URL 파라미터에서 firstId/lastId를 완전히 제거하는 유틸
function buildParams(base: Record<string, string>, remove: string[] = []) {
  const p = new URLSearchParams(base);
  remove.forEach(k => p.delete(k));
  return p;
}

// 동적 키 정렬 로직
function sortDynamicKeys(keys: Set<string>): string[] {
  return Array.from(keys).sort((a, b) => {
    const ai = PRIORITY_KEYS.indexOf(a);
    const bi = PRIORITY_KEYS.indexOf(b);
    if (ai !== -1 && bi !== -1) return ai - bi;
    if (ai !== -1) return -1;
    if (bi !== -1) return 1;
    return a.localeCompare(b);
  });
}

function ExcelPageContent() {
  const [searchParams, setSearchParams] = useSearchParams();
  const isMobile = useIsMobile();
  const { showDeleted, toggle: showDeletedToggle, isAdmin } = useShowDeleted();
  const { message: msg, modal } = App.useApp();

  const [data, setData] = useState<SurveyData[]>([]);
  const [loading, setLoading] = useState(true);
  const [total, setTotal] = useState(0);
  // 🔥 부분검색(클라이언트 필터링) 모드에서 사용하는 전체 매칭 결과
  const [clientMatches, setClientMatches] = useState<SurveyData[]>([]);
  const [dynamicKeys, setDynamicKeys] = useState<string[]>([]);
  const [surveyList, setSurveyList] = useState<SurveyListData[]>([]);
  const [selectedRowKeys, setSelectedRowKeys] = useState<React.Key[]>([]);
  // 🔥 선택형 질문 키(질문 제목)를 별도 추적: 테이블에서 제외, 엑셀에서만 표시
  const [questionKeys, setQuestionKeys] = useState<Set<string>>(new Set());

  // URL에서 파생되는 값들
  const selectedCollectionName = searchParams.get("targetCollection") || "";
  const searchType = searchParams.get("type") || "성함";
  const searchText = searchParams.get("text") || "";
  const currentPage = Number(searchParams.get("page")) || 1;

  // 로컬 검색 입력값 (URL과 분리)
  const [localSearchType, setLocalSearchType] = useState(searchType);
  const [localSearchText, setLocalSearchText] = useState(searchText);

  // ─── Survey 목록 로드 ────────────────────────────────────────────
  useEffect(() => {
    const fetchSurveyList = async () => {
      try {
        const snap = await getDocs(query(collection(db, "survey_list"), orderBy("created_at", "desc")));
        const list = snap.docs.map(d => ({ id: d.id, ...d.data() })) as SurveyListData[];
        setSurveyList(list);

        const first = list.find(s => !isDeleted(s));
        if (first && !searchParams.get("targetCollection")) {
          setSearchParams(
            { targetCollection: first.name, page: "1", type: "성함", text: "" },
            { replace: true }
          );
        }
      } catch {
        const snap = await getDocs(collection(db, "survey_list"));
        const list = snap.docs.map(d => ({ id: d.id, ...d.data() })) as SurveyListData[];
        setSurveyList(list);
        const first = list.find(s => !isDeleted(s));
        if (first && !searchParams.get("targetCollection")) {
          setSearchParams({ targetCollection: first.name, page: "1", type: "성함", text: "" }, { replace: true });
        }
      }
    };
    fetchSurveyList();
  }, []);

  // 🔥 선택된 설문지가 선택형이면 질문 키 집합을 파생
  useEffect(() => {
    if (!selectedCollectionName || surveyList.length === 0) {
      setQuestionKeys(new Set());
      return;
    }
    const matched = surveyList.find((s: any) => s.name === selectedCollectionName) as any;
    if (matched && matched.page_type === "selective" && Array.isArray(matched.questions)) {
      const qKeys = new Set<string>(matched.questions.map((q: any) => (q.title ? q.title.trim() : "")));
      setQuestionKeys(qKeys);
    } else {
      setQuestionKeys(new Set());
    }
  }, [selectedCollectionName, surveyList]);

  // ─── 부분검색(클라이언트 필터링) 조회 ───────────────────────────
  // Firestore는 contains 검색을 지원하지 않으므로, 전체 로드 후 클라이언트에서 부분 일치 필터링
  // 소프트 삭제(deleted_at)된 응답은 여기서 제외한다. 검색어가 없으면 삭제되지 않은 전체가 대상이다.
  // (기존 응답 문서에는 deleted_at 필드가 없어 서버 쿼리로는 거를 수 없으므로 목록 조회는 모두 이 경로를 쓴다.)
  const fetchClientSearch = useCallback(async (
    col: string,
    type: string,
    text: string,
    page: number,
    cached?: SurveyData[]
  ) => {
    if (!col) return;
    setLoading(true);
    try {
      let matches = cached;

      if (!matches) {
        const snap = await getDocs(query(collection(db, col), orderBy("created_at", "desc")));
        const allRows = (snap.docs.map(d => ({ id: d.id, ...(d.data() as object) })) as SurveyData[]).filter(row => showDeleted || !isDeleted(row));
        const keyword = text.trim().toLowerCase();
        matches = !keyword ? allRows : allRows.filter(row => {
          const val = row[type];
          return val !== undefined && val !== null && String(val).toLowerCase().includes(keyword);
        });
        setClientMatches(matches);
      }

      setTotal(matches.length);

      // 동적 키 구성
      const keysSet = new Set<string>();
      matches.forEach(r => Object.keys(r).forEach(k => { if (!EXCLUDED_KEYS.includes(k)) keysSet.add(k); }));
      setDynamicKeys(sortDynamicKeys(keysSet));

      // 클라이언트 페이지네이션 slice
      const start = (page - 1) * PAGE_SIZE;
      setData(matches.slice(start, start + PAGE_SIZE));
    } catch (e: any) {
      console.error("Firebase Error:", e);
      msg.error("검색 데이터 로드 실패");
    } finally {
      setLoading(false);
    }
  }, [msg, showDeleted]);

  // 🔥 부분검색 캐시 재사용을 위한 마지막 검색 시그니처 추적
  const lastSearchSigRef = useRef<string>("");

  // ─── URL 변경 시 재조회 ──────────────────────────────────────────
  useEffect(() => {
    const col = searchParams.get("targetCollection") || "";
    const type = searchParams.get("type") || "성함";
    const text = searchParams.get("text") || "";
    const page = Number(searchParams.get("page")) || 1;

    setLocalSearchType(type);
    setLocalSearchText(text);
    setSelectedRowKeys([]);

    if (!col) { setLoading(false); return; }

    // 검색어 유무와 관계없이 클라이언트 필터링 + 클라이언트 페이지네이션 (삭제 제외)
    const sig = `${col}|${type}|${text.trim()}|${showDeleted}`;
    if (sig === lastSearchSigRef.current && clientMatches.length > 0) {
      // 페이지만 바뀐 경우: 캐시 재사용(재조회 없이 slice)
      fetchClientSearch(col, type, text, page, clientMatches);
    } else {
      lastSearchSigRef.current = sig;
      fetchClientSearch(col, type, text, page);
    }
  }, [
    searchParams.get("targetCollection"),
    searchParams.get("text"),
    searchParams.get("type"),
    searchParams.get("page"),
    showDeleted,
  ]);

  // ─── 핸들러 ─────────────────────────────────────────────────────
  const handleSurveyChange = (name: string) => {
    setSearchParams({ targetCollection: name, page: "1", type: "성함", text: "" });
  };

  const handleSearch = () => {
    setSearchParams({ targetCollection: selectedCollectionName, page: "1", type: localSearchType, text: localSearchText });
  };

  const handleRefresh = () => {
    setLocalSearchText("");
    setLocalSearchType("성함");
    const target = surveyList.find(s => !isDeleted(s))?.name || "";
    setSearchParams(target ? { targetCollection: target } : {});
  };

  // 삭제 후 커서 ID 없이 1페이지로 복귀 — 핵심 수정 포인트
  const resetToFirstPage = () => {
    const params: Record<string, string> = {
      targetCollection: selectedCollectionName,
      page: "1",
      type: searchType,
      text: searchText,
    };
    // firstId, lastId를 아예 포함하지 않음 → 'first' direction으로 강제
    setSearchParams(params, { replace: true });
  };

  const handleDeleteSingle = async (id: string) => {
    if (!selectedCollectionName) return;
    try {
      setLoading(true);
      await softDelete(doc(db, selectedCollectionName, id));
      
      trackAction("설문 응답 삭제", selectedCollectionName);
      alert("성공적으로 삭제되었습니다.");
      
      // 가장 확실하고 간단하게 새로고침 처리
      window.location.reload();
      
    } catch (error) {
      console.error("삭제 실패:", error);
      msg.error("삭제 처리에 실패했습니다.");
      setLoading(false); 
    }
  };

  // 복구(관리자 전용): deleted_at 만 지운다.
  const handleRestoreSingle = async (id: string) => {
    if (!selectedCollectionName) return;
    try {
      setLoading(true);
      await restoreDeleted(doc(db, selectedCollectionName, id));
      trackAction("설문 응답 복구", selectedCollectionName);
      alert("복구되었습니다.");
      window.location.reload();
    } catch (error) {
      console.error("복구 실패:", error);
      msg.error("복구 처리에 실패했습니다.");
      setLoading(false);
    }
  };

  // 영구 삭제(관리자 전용, 이미 소프트 삭제된 응답만). 복구할 수 없다.
  const handleHardDeleteSingle = async (id: string) => {
    if (!selectedCollectionName) return;
    try {
      setLoading(true);
      await deleteDoc(doc(db, selectedCollectionName, id));
      trackAction("설문 응답 영구 삭제", selectedCollectionName);
      alert("영구 삭제되었습니다.");
      window.location.reload();
    } catch (error) {
      console.error("영구 삭제 실패:", error);
      msg.error("영구 삭제 처리에 실패했습니다.");
      setLoading(false);
    }
  };

  const handleDeleteBulk = async () => {
    if (!selectedCollectionName || selectedRowKeys.length === 0) return;
    try {
      setLoading(true);
      await Promise.all(
        selectedRowKeys.map((id) => softDelete(doc(db, selectedCollectionName, String(id))))
      );
      
      trackAction("설문 응답 일괄 삭제", `${selectedCollectionName} ${selectedRowKeys.length}건`);
      alert(`${selectedRowKeys.length}건의 데이터가 삭제되었습니다.`);
      
      // 일괄 삭제 후에도 똑같이 새로고침
      window.location.reload();
  
    } catch (error) {
      console.error("일괄 삭제 실패:", error);
      msg.error("일괄 삭제 처리에 실패했습니다.");
      setLoading(false); 
    }
  };

  // ─── CSV 다운로드 ────────────────────────────────────────────────
  const executeDownload = async () => {
    if (!selectedCollectionName) return;
    trackAction("CSV 다운로드", selectedCollectionName);
    setLoading(true);
    try {
      // 🔥 부분검색과 동일하게: 전체 로드 후 검색어가 있으면 클라이언트에서 contains 필터링
      const snap = await getDocs(query(collection(db, selectedCollectionName), orderBy("created_at", "desc")));
      let allData = (snap.docs.map(d => ({ id: d.id, ...(d.data() as object) })) as SurveyData[]).filter(row => !isDeleted(row));

      if (searchText.trim()) {
        const keyword = searchText.trim().toLowerCase();
        allData = allData.filter(row => {
          const val = row[searchType];
          return val !== undefined && val !== null && String(val).toLowerCase().includes(keyword);
        });
      }

      const keysSet = new Set<string>();
      allData.forEach(r => Object.keys(r).forEach(k => { if (!EXCLUDED_KEYS.includes(k)) keysSet.add(k); }));
      const keys = sortDynamicKeys(keysSet);

      const escapeCell = (v: string) =>
        v.includes(",") || v.includes("\n") || v.includes('"')
          ? `"${v.replace(/"/g, '""')}"` : v;
      const headers = ["No", "신청시간", ...keys].map(escapeCell);
      const rows = allData.map((item, i) => {
        const cells = [String(allData.length - i), formatDateTime(item.created_at, "미정")];
        keys.forEach(k => {
          let val = item[k] !== undefined ? String(item[k]) : "";
          if (k === "연락처" || (val.startsWith("0") && !isNaN(Number(val.replace(/-/g, ""))))) val = `="${val}"`;
          cells.push(escapeCell(val));
        });
        return cells;
      });

      const csv = "\ufeff" + [headers.join(","), ...rows.map(r => r.join(","))].join("\n");
      const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8;" }));
      const now = new Date();
      const datePart = now.toISOString().slice(0, 10).replace(/-/g, "");
      const timePart = now.toTimeString().slice(0, 8).replace(/:/g, "");
      const fileName = `${selectedCollectionName}_${datePart}_${timePart}.csv`;
      Object.assign(document.createElement("a"), { href: url, download: fileName }).click();
      URL.revokeObjectURL(url);
      msg.success("다운로드 완료");
    } catch {
      msg.error("다운로드 실패");
    } finally {
      setLoading(false);
    }
  };

  // ─── 테이블 컬럼 ─────────────────────────────────────────────────
  // 🔥 테이블에서는 선택형 질문 키를 제외하고 표시 (엑셀 다운로드에서는 포함됨)
  const tableKeys = dynamicKeys.filter(key => ( !questionKeys.has(key) && PRIORITY_KEYS.includes(key) ));
  // 표(PC)와 카드(모바일)가 같은 버튼을 쓴다. 영구 삭제는 관리자 로그인 시 삭제 버튼 아래(삭제된 행은 단독)에 보인다.
  const renderRowAction = (record: SurveyData) => {
    const hardDeleteButton = isAdmin && (
      <Popconfirm
        title="영구 삭제하시겠습니까?"
        description="복구할 수 없습니다."
        onConfirm={() => handleHardDeleteSingle(record.id)}
        okText="영구 삭제" cancelText="취소" okButtonProps={{ danger: true }}
      >
        <Button type="primary" danger icon={<Trash2 size={14} />} size={isMobile ? "large" : "small"} block={isMobile}>영구 삭제</Button>
      </Popconfirm>
    );
    const restoreButton = isAdmin && (
      <Popconfirm
        title="복구하시겠습니까?"
        onConfirm={() => handleRestoreSingle(record.id)}
        okText="복구" cancelText="취소"
      >
        <Button type="primary" icon={<Undo2 size={14} />} size={isMobile ? "large" : "small"} block={isMobile}
          style={{ backgroundColor: "#27ae60", borderColor: "#27ae60" }}>복구</Button>
      </Popconfirm>
    );
    if (isDeleted(record)) {
      return isAdmin ? (
        <div style={isMobile
          ? { display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }
          : { display: "inline-flex", flexDirection: "column", gap: 6 }}>
          {restoreButton}
          {hardDeleteButton}
        </div>
      ) : "-";
    }
    return (
      <div style={isMobile
        ? { display: "grid", gridTemplateColumns: hardDeleteButton ? "1fr 1fr" : "1fr", gap: 8 }
        : { display: "inline-flex", flexDirection: "column", gap: 6 }}>
        <Popconfirm
          title="삭제하시겠습니까?"
          description="삭제 처리되며, 관리자만 삭제된 항목 보기로 확인할 수 있습니다."
          onConfirm={() => handleDeleteSingle(record.id)}
          okText="삭제" cancelText="취소" okButtonProps={{ danger: true }}
        >
          <Button type="primary" danger icon={<Trash2 size={14} />} size={isMobile ? "large" : "small"} block={isMobile}>삭제</Button>
        </Popconfirm>
        {hardDeleteButton}
      </div>
    );
  };

  const columns: ColumnsType<SurveyData> = [
    { title: "No.", key: "no", width: 70, align: "center",
      render: (_, __, i) => total - ((currentPage - 1) * PAGE_SIZE) - i },
    { title: "신청시간", dataIndex: "created_at", key: "created_at", width: 200,
      render: (val, record) => (
        <span style={{ whiteSpace: "nowrap" }}>
          {formatDateTime(val, "미정")}
          {isDeleted(record) && <Tag color="red" style={{ marginLeft: 8 }}>삭제됨</Tag>}
        </span>
      ) },
    ...tableKeys.map(key => ({
      title: key, dataIndex: key, key,
      render: (text: any) => key === "성함" ? <Text strong>{text || "-"}</Text> : (text || "-"),
    })),
    { title: "관리", key: "action", width: 110, align: "center", fixed: "right" as const,
      render: (_, record) => renderRowAction(record) },
  ];

  // 🔥 선택형 질문 키가 있으면 상단에 안내 뱃지 표시용 플래그
  const hasHiddenQuestionCols = questionKeys.size > 0;

  const totalPages = Math.ceil(total / PAGE_SIZE) || 1;

  return (
    <div className="page-container" style={{ padding: "40px 20px", maxWidth: "1200px", margin: "0 auto" }}>
      <Card variant="borderless" className="shadow-sm">
        <Space orientation="vertical" size="large" style={{ width: "100%" }}>

          {/* 헤더 */}
          <div style={{ display: "flex", flexWrap: "wrap", gap: 12, justifyContent: "space-between", alignItems: "center" }}>
            <div>
              <Title level={isMobile ? 4 : 3} style={{ margin: 0 }}>설문 리스트</Title>
              <Text type="secondary">Total <Text strong>{total}</Text> records</Text>
            </div>
            {/* 모바일: 버튼 2열(선택 삭제는 한 줄 전체), PC: 가로 나열 */}
            <div style={isMobile
              ? { display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, width: "100%" }
              : { display: "flex", flexWrap: "wrap", gap: 8 }}>
              {selectedRowKeys.length > 0 && (
                <Button danger type="primary" icon={<Trash2 size={14} />}
                  size={isMobile ? "large" : "middle"}
                  style={isMobile ? { gridColumn: "1 / -1" } : undefined}
                  onClick={() => modal.confirm({
                    title: "선택 항목 일괄 삭제",
                    content: `선택한 ${selectedRowKeys.length}건을 삭제하시겠습니까?`,
                    okText: "일괄 삭제", okButtonProps: { danger: true }, cancelText: "취소",
                    onOk: handleDeleteBulk,
                  })}
                >
                  선택 삭제 ({selectedRowKeys.length})
                </Button>
              )}
              <Button size={isMobile ? "large" : "middle"} icon={<RefreshCw size={14} className={loading ? "animate-spin" : ""} />} onClick={handleRefresh}>새로고침</Button>
              <Button type="primary" icon={<Download size={14} />}
                size={isMobile ? "large" : "middle"}
                style={{ backgroundColor: "#27ae60", borderColor: "#27ae60" }}
                onClick={() => modal.confirm({
                  title: "데이터 다운로드", content: "현재 조건으로 CSV를 다운로드하시겠습니까?",
                  onOk: executeDownload,
                })}
              >
                엑셀 다운로드
              </Button>
            </div>
          </div>

          {/* 설문지 선택 */}
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <Space size={16} wrap>
              <Text type="secondary" strong>설문지 선택</Text>
              {showDeletedToggle}
            </Space>
            <Select
              value={selectedCollectionName || undefined}
              style={{ width: "100%", maxWidth: isMobile ? undefined : 300 }}
              size={isMobile ? "large" : "middle"}
              onChange={handleSurveyChange}
              placeholder="설문지를 선택해주세요"
            >
              {surveyList
                .filter(s => showDeleted || !isDeleted(s))
                .map(s => <Option key={s.id} value={s.name}>{s.name || s.title}{isDeleted(s) ? " (삭제됨)" : ""}</Option>)}
            </Select>
          </div>

          {/* 검색 */}
          <Space.Compact style={{ width: "100%", maxWidth: 600 }} size={isMobile ? "large" : "middle"}>
            <Select value={localSearchType} style={{ width: isMobile ? 92 : 120, flexShrink: 0 }} onChange={setLocalSearchType}>
              {PRIORITY_KEYS.map(k => <Option key={k} value={k}>{k}</Option>)}
            </Select>
            <Input
              placeholder={isMobile ? "부분 검색" : "부분 검색 (포함되는 값 검색)"}
              value={localSearchText}
              onChange={e => setLocalSearchText(e.target.value)}
              onPressEnter={handleSearch}
            />
            <Button type="primary" icon={<Search size={16} />} onClick={handleSearch}>{isMobile ? null : "검색"}</Button>
          </Space.Compact>

          {/* 테이블 */}
          {hasHiddenQuestionCols && (
            <div style={{ padding: '8px 14px', backgroundColor: '#fffbe6', border: '1px solid #ffe58f', borderRadius: '8px', fontSize: '13px', color: '#7c5c00' }}>
              📊 이 설문지는 <strong>선택형</strong> 페이지입니다. 질문 항목 ({Array.from(questionKeys).join(', ')}) 은 테이블에서 숨겨지며, <strong>엑셀 다운로드</strong> 시 포함됩니다.
            </div>
          )}
          {isMobile ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 10, opacity: loading ? 0.5 : 1 }}>
              {data.length === 0 && !loading && (
                <Text type="secondary" style={{ textAlign: "center", padding: "24px 0" }}>데이터가 없습니다.</Text>
              )}
              {data.map((record, i) => (
                <Card key={record.id} size="small" style={{ borderColor: "#e5e7eb" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
                    <Checkbox
                      disabled={isDeleted(record)}
                      checked={selectedRowKeys.includes(record.id)}
                      onChange={(e) => setSelectedRowKeys(prev =>
                        e.target.checked ? [...prev, record.id] : prev.filter(k => k !== record.id))}
                    />
                    <Text strong>No. {total - ((currentPage - 1) * PAGE_SIZE) - i}</Text>
                    {isDeleted(record) && <Tag color="red" style={{ margin: 0 }}>삭제됨</Tag>}
                    <Text type="secondary" style={{ fontSize: 12, marginLeft: "auto" }}>
                      {formatDateTime(record.created_at, "미정")}
                    </Text>
                  </div>
                  <div style={{ display: "grid", gridTemplateColumns: "72px 1fr", gap: "4px 8px", fontSize: 14, marginBottom: 10 }}>
                    {tableKeys.map(key => (
                      <div key={key} style={{ display: "contents" }}>
                        <Text type="secondary">{key}</Text>
                        <span style={{ wordBreak: "break-all", fontWeight: key === "성함" ? 700 : 400 }}>{record[key] || "-"}</span>
                      </div>
                    ))}
                  </div>
                  {renderRowAction(record)}
                </Card>
              ))}
            </div>
          ) : (
          <Table
            rowSelection={{ selectedRowKeys, onChange: keys => setSelectedRowKeys(keys), getCheckboxProps: (record) => ({ disabled: isDeleted(record) }) }}
            dataSource={data}
            columns={columns}
            rowKey="id"
            loading={loading}
            pagination={false}
            scroll={{ x: "max-content" }}
          />
          )}

          {/* 페이지네이션 */}
          <div style={{ display: "flex", justifyContent: "center", alignItems: "center", gap: 20 }}>
            <Button icon={<ChevronLeft size={16} />} disabled={currentPage === 1 || loading}
              onClick={() => setSearchParams({ targetCollection: selectedCollectionName, page: String(currentPage - 1), type: searchType, text: searchText })}>
              이전
            </Button>
            <Text strong>{currentPage} / {totalPages}</Text>
            <Button disabled={currentPage >= totalPages || loading}
              onClick={() => setSearchParams({ targetCollection: selectedCollectionName, page: String(currentPage + 1), type: searchType, text: searchText })}>
              다음 <ChevronRight size={16} style={{ marginLeft: 4 }} />
            </Button>
          </div>

        </Space>
      </Card>
    </div>
  );
}

export default function AdminExcelPage() {
  return (
    <ConfigProvider theme={{ token: { colorPrimary: "#27ae60" } }}>
      <App><ExcelPageContent /></App>
    </ConfigProvider>
  );
}