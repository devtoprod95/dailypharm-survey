import { useEffect, useState } from "react";
import { trackAction } from "../../lib/tracker";
import { useNavigate } from "react-router-dom";
import { collection, getDocs, doc, query, orderBy, writeBatch, deleteDoc } from "firebase/firestore";
import { db } from "../../lib/firebase";
import { deleteImagesFromRepo } from "../../lib/github";
import { isDeleted, softDelete, restoreDeleted } from "../../lib/softDelete";
import { formatDateTime } from "../../lib/formatDate";
import { useIsMobile } from "../../lib/useIsMobile";
import { useShowDeleted } from "../../components/ShowDeletedToggle";
import { Table, Button, Space, Typography, Card, Tag } from "antd"; 
import { Plus, Trash2, Undo2, ExternalLink, ChevronLeft, ChevronRight } from "lucide-react"; 
import LoadingOverlay from "../../components/LoadingOverlay";

const { Title, Text } = Typography;

const PAGE_SIZE = 10;

export default function LandingListPage() {
  const navigate = useNavigate();
  const isMobile = useIsMobile();
  const { showDeleted, toggle: showDeletedToggle, isAdmin } = useShowDeleted();
  const [list, setList] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [currentPage, setCurrentPage] = useState(1);
  const [deleting, setDeleting] = useState(false);
  const [deleteMsg, setDeleteMsg] = useState("삭제하는 중...");

  const fetchList = async () => {
    setLoading(true);
    try {
      const q = query(collection(db, "survey_list"), orderBy("created_at", "desc"));
      const snapshot = await getDocs(q);
      setList(snapshot.docs.map(d => ({ id: d.id, ...d.data() })).filter(row => showDeleted || !isDeleted(row)));
    } catch (e) {
      alert("목록을 불러오지 못했습니다."); 
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { fetchList(); setCurrentPage(1); }, [showDeleted]);

  // 소프트 삭제: 문서에 deleted_at 만 기록한다. 응답 컬렉션과 GitHub 이미지는 그대로 둔다.
  const handleDelete = async (id: string, name: string) => {
    if (!window.confirm("정말 삭제하시겠습니까?")) return;

    setDeleting(true);
    try {
      await softDelete(doc(db, "survey_list", id));

      trackAction("랜딩 삭제", name);
      alert("삭제되었습니다."); 
      setCurrentPage(1);
      fetchList();
    } catch (e) {
      alert("삭제 실패"); 
    } finally {
      setDeleting(false);
    }
  };

  // 복구(관리자 전용): deleted_at 만 지운다. 소프트 삭제 때 아무것도 지우지 않았으므로 그대로 되돌아온다.
  const handleRestore = async (id: string, name: string) => {
    if (!window.confirm(`"${name}" 을(를) 복구하시겠습니까?`)) return;
    try {
      await restoreDeleted(doc(db, "survey_list", id));
      trackAction("랜딩 복구", name);
      alert("복구되었습니다.");
      fetchList();
    } catch (e) {
      alert("복구 실패");
    }
  };

  // 영구 삭제(관리자 전용, 이미 소프트 삭제된 랜딩만): 이미지 + 응답 컬렉션 + 문서를 완전히 지운다. 복구할 수 없다.
  const handleHardDelete = async (id: string, name: string) => {
    if (!window.confirm(`"${name}" 을(를) 영구 삭제합니다.\n등록된 이미지와 모든 응답 데이터가 함께 삭제되며 복구할 수 없습니다. 계속할까요?`)) return;

    setDeleting(true);
    try {
      // 1. GitHub 이미지 삭제 (best-effort: 실패하면 계속할지 묻는다)
      setDeleteMsg("이미지를 삭제하는 중...");
      let imagesSkipped = false;
      try {
        imagesSkipped = !(await deleteImagesFromRepo(name));
      } catch (imgErr) {
        console.error("이미지 삭제 실패:", imgErr);
        setDeleting(false);
        if (!window.confirm("이미지 삭제에 실패했습니다. 설문 데이터만 삭제를 계속할까요?")) return;
        setDeleting(true);
      }

      // 2. 응답 컬렉션 삭제 (배치 500건 제한)
      setDeleteMsg("응답 데이터를 삭제하는 중...");
      const replySnapshot = await getDocs(collection(db, name));
      for (let i = 0; i < replySnapshot.docs.length; i += 500) {
        const batch = writeBatch(db);
        replySnapshot.docs.slice(i, i + 500).forEach((d) => batch.delete(d.ref));
        await batch.commit();
      }

      // 3. survey_list 문서 삭제
      setDeleteMsg("설문지를 삭제하는 중...");
      await deleteDoc(doc(db, "survey_list", id));

      trackAction("랜딩 영구 삭제", name);
      alert(imagesSkipped
        ? "영구 삭제되었습니다.\n[개발 모드] GitHub 저장소의 이미지는 삭제하지 않았습니다. (운영 저장소 보호)"
        : "영구 삭제되었습니다.");
      setCurrentPage(1);
      fetchList();
    } catch (e) {
      console.error(e);
      alert("영구 삭제 실패");
    } finally {
      setDeleting(false);
      setDeleteMsg("삭제하는 중...");
    }
  };

  const handleViewLanding = (recordId: string) => {
    const baseUrl = window.location.origin + window.location.pathname;
    const landingUrl = `${baseUrl}#/landing/view/${recordId}`;
    window.open(landingUrl, "_blank"); 
  };

  // 표(PC)와 카드(모바일)가 같은 버튼을 쓴다. 영구 삭제는 관리자 로그인 시 삭제 버튼 아래(삭제된 행은 단독)에 보인다.
  const renderActions = (record: any) => {
    const hardDeleteButton = isAdmin && (
      <Button block size={isMobile ? "large" : "middle"} danger type="primary" icon={<Trash2 size={14} />}
        onClick={(e) => { e.stopPropagation(); handleHardDelete(record.id, record.name); }}>
        영구 삭제
      </Button>
    );
    const restoreButton = isAdmin && (
      <Button block size={isMobile ? "large" : "middle"} type="primary" icon={<Undo2 size={14} />}
        style={{ backgroundColor: "#27ae60", borderColor: "#27ae60" }}
        onClick={(e) => { e.stopPropagation(); handleRestore(record.id, record.name); }}>
        복구
      </Button>
    );
    if (isDeleted(record)) {
      return isAdmin ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 8, width: "100%" }}>
          {restoreButton}
          {hardDeleteButton}
        </div>
      ) : "-";
    }
    return (
      <div style={isMobile
        ? { display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }
        : { display: "flex", flexDirection: "column", gap: 8, width: "100%" }}>
        <Button
          block
          size={isMobile ? "large" : "middle"}
          type="primary"
          icon={<ExternalLink size={14} />}
          style={{ backgroundColor: '#5b8def', borderColor: '#5b8def' }}
          onClick={(e) => { e.stopPropagation(); handleViewLanding(record.id); }}
        >
          랜딩 이동
        </Button>
        <Button block size={isMobile ? "large" : "middle"} danger icon={<Trash2 size={14} />} onClick={(e) => { e.stopPropagation(); handleDelete(record.id, record.name); }}>삭제</Button>
        {hardDeleteButton && <div style={isMobile ? { gridColumn: "1 / -1" } : undefined}>{hardDeleteButton}</div>}
      </div>
    );
  };

  const columns = [
    {
      title: (
        <span>
          설문지명
          <br />
          <span style={{ fontSize: 12, color: '#8c8c8c', fontWeight: 'normal' }}>설문지 상태</span>
        </span>
      ),
      dataIndex: "name",
      key: "name",
      width: 260,
      render: (val: string, record: any) => (
        <Space orientation="vertical" size={4}>
          <span>{val}</span>
          {record.status === "closed"
            ? <Tag color="default" style={{ margin: 0 }}>모집완료</Tag>
            : <Tag color="green" style={{ margin: 0 }}>모집중</Tag>}
          {isDeleted(record) && <Tag color="red" style={{ margin: 0 }}>삭제됨</Tag>}
        </Space>
      ),
    },
    {
      title: "페이지 타입",
      dataIndex: "page_type",
      key: "page_type",
      width: 120,
      render: (val: string) =>
        val === "selective"
          ? <Tag color="red">선택형</Tag>
          : <Tag color="blue">일반형</Tag>,
    },
    {
      title: (
        <span>
          생성일시
          <br />
          수정일시
        </span>
      ),
      key: "dates",
      width: 260,
      render: (_: any, record: any) => (
        <Space orientation="vertical" size={2} style={{ whiteSpace: 'nowrap' }}>
          <span>
            생성 : {formatDateTime(record.created_at)}
          </span>
          <span>
            수정 : {formatDateTime(record.updated_at)}
          </span>
          {isDeleted(record) && (
            <span>삭제 : {formatDateTime(record.deleted_at)}</span>
          )}
        </Space>
      ),
    },
    {
      title: "관리",
      key: "action",
      width: 180,
      fixed: "right" as const,
      render: (_: any, record: any) => renderActions(record),
    },
  ];

  const totalPages = Math.ceil(list.length / PAGE_SIZE) || 1;
  const pagedList = list.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);

  return (
    <div className="page-container" style={{ padding: "40px 20px", maxWidth: "1200px", margin: "0 auto" }}>
      <LoadingOverlay open={deleting} message={deleteMsg} description="잠시만 기다려 주세요" />
      <Card variant="borderless" className="shadow-sm">
        <div style={{ display: "flex", flexWrap: "wrap", gap: 12, justifyContent: "space-between", alignItems: "center", marginBottom: 20 }}>
          <Space size={16} wrap>
            <Title level={isMobile ? 4 : 3} style={{ margin: 0 }}>랜딩 관리</Title>
            {showDeletedToggle}
          </Space>
          <Button
            type="primary"
            block={isMobile}
            size={isMobile ? "large" : "middle"}
            icon={<Plus size={14} />}
            onClick={() => navigate("/landing/store")}
            style={{ backgroundColor: '#27ae60', borderColor: '#27ae60' }}
          >
            랜딩 페이지 등록
          </Button>
        </div>

        {isMobile ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 12, opacity: loading ? 0.5 : 1 }}>
            {pagedList.length === 0 && !loading && (
              <Text type="secondary" style={{ textAlign: "center", padding: "24px 0" }}>등록된 랜딩이 없습니다.</Text>
            )}
            {pagedList.map((record) => (
              <Card
                key={record.id}
                size="small"
                hoverable={!isDeleted(record)}
                onClick={() => { if (!isDeleted(record)) navigate(`/landing/store/${record.id}`); }}
                style={{ borderColor: "#e5e7eb" }}
              >
                <div style={{ fontWeight: 700, fontSize: 15, wordBreak: "break-all", marginBottom: 6 }}>{record.name}</div>
                <Space size={4} wrap style={{ marginBottom: 8 }}>
                  {record.status === "closed"
                    ? <Tag color="default" style={{ margin: 0 }}>모집완료</Tag>
                    : <Tag color="green" style={{ margin: 0 }}>모집중</Tag>}
                  {record.page_type === "selective"
                    ? <Tag color="red" style={{ margin: 0 }}>선택형</Tag>
                    : <Tag color="blue" style={{ margin: 0 }}>일반형</Tag>}
                  {isDeleted(record) && <Tag color="red" style={{ margin: 0 }}>삭제됨</Tag>}
                </Space>
                <div style={{ fontSize: 12, color: "#8c8c8c", lineHeight: 1.6, marginBottom: 10 }}>
                  <div>생성 : {formatDateTime(record.created_at)}</div>
                  <div>수정 : {formatDateTime(record.updated_at)}</div>
                  {isDeleted(record) && <div>삭제 : {formatDateTime(record.deleted_at)}</div>}
                </div>
                {renderActions(record)}
              </Card>
            ))}
          </div>
        ) : (
        <Table 
          dataSource={pagedList} 
          columns={columns} 
          rowKey="id" 
          loading={loading} 
          onRow={(record) => ({
            // 삭제된 랜딩은 수정 화면이 열리지 않으므로 이동하지 않는다.
            onClick: () => { if (!isDeleted(record)) navigate(`/landing/store/${record.id}`); },
            style: { cursor: isDeleted(record) ? 'default' : 'pointer' },
          })}
          pagination={false}
          scroll={{ x: "max-content" }}
        />
        )}

        {/* 페이지네이션 (설문 리스트와 통일) */}
        <div style={{ display: "flex", justifyContent: "center", alignItems: "center", gap: 20, marginTop: 24 }}>
          <Button icon={<ChevronLeft size={16} />} disabled={currentPage === 1 || loading}
            onClick={() => setCurrentPage(p => Math.max(1, p - 1))}>
            이전
          </Button>
          <Text strong>{currentPage} / {totalPages}</Text>
          <Button disabled={currentPage >= totalPages || loading}
            onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}>
            다음 <ChevronRight size={16} style={{ marginLeft: 4 }} />
          </Button>
        </div>
      </Card>
    </div>
  );
}