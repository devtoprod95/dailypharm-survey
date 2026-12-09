import { useEffect, useState, useCallback } from "react";
import { trackAction } from "../lib/tracker";
import { isDeleted, softDelete } from "../lib/softDelete";
import { formatDateTime } from "../lib/formatDate";
import { useShowDeleted } from "../components/ShowDeletedToggle";
import { useIsMobile } from "../lib/useIsMobile";
import { db } from "../lib/firebase";
import {
  collection, addDoc, getDocs, query, orderBy, serverTimestamp, deleteDoc, doc,
} from "firebase/firestore";
import {
  Card, Typography, Form, Input, Select, Button, Space, Spin, Tag,
  App, ConfigProvider, Empty, Popconfirm,
} from "antd";
import { Send, RefreshCw, MessageSquarePlus, Trash2 } from "lucide-react";
import RichTextEditor, { sanitizeHtml, isHtmlEmpty } from "../components/RichTextEditor";
import { sendFeatureRequestNotice } from "../lib/telegram";

const { Title, Text, Paragraph } = Typography;
const { Option } = Select;

const COLLECTION = "feature_requests";

// 요청 유형 정의
const REQUEST_TYPES: Record<string, { label: string; color: string }> = {
  feature: { label: "기능 요청", color: "blue" },
  bug: { label: "버그 신고", color: "red" },
  improve: { label: "개선 제안", color: "green" },
  question: { label: "문의", color: "gold" },
  etc: { label: "기타", color: "default" },
};

interface FeatureRequest {
  id: string;
  type: string;
  title: string;
  author: string;
  content: string;
  client_id?: string;
  ip?: string;
  created_at?: any;
  deleted_at?: any;
}

// ─── 브라우저 고유 ID (본인 글 판별용) ──────────────────────────
const CLIENT_ID_KEY = "fr_client_id";
function getClientId(): string {
  try {
    let id = localStorage.getItem(CLIENT_ID_KEY);
    if (!id) {
      id =
        typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID()
          : `c_${Date.now()}_${Math.random().toString(36).slice(2)}`;
      localStorage.setItem(CLIENT_ID_KEY, id);
    }
    return id;
  } catch {
    return "";
  }
}

// 공인 IP 조회 (보조 정보, 실패해도 등록은 진행)
async function fetchPublicIp(): Promise<string> {
  try {
    const res = await fetch("https://api.ipify.org?format=json");
    if (!res.ok) return "";
    const data = await res.json();
    return data.ip || "";
  } catch {
    return "";
  }
}

function FeatureRequestContent() {
  const { message: msg } = App.useApp();
  const [form] = Form.useForm();
  const [list, setList] = useState<FeatureRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const clientId = getClientId();
  const isMobile = useIsMobile();
  const { showDeleted, toggle: showDeletedToggle, isAdmin } = useShowDeleted();

  // ─── 목록 로드 ──────────────────────────────────────────────
  const fetchList = useCallback(async () => {
    setLoading(true);
    try {
      const snap = await getDocs(
        query(collection(db, COLLECTION), orderBy("created_at", "desc"))
      );
      setList((snap.docs.map((d) => ({ id: d.id, ...(d.data() as object) })) as FeatureRequest[]).filter((r) => showDeleted || !isDeleted(r)));
    } catch (e) {
      // 정렬 인덱스 등 문제 시 정렬 없이 재시도
      try {
        const snap = await getDocs(collection(db, COLLECTION));
        setList((snap.docs.map((d) => ({ id: d.id, ...(d.data() as object) })) as FeatureRequest[]).filter((r) => showDeleted || !isDeleted(r)));
      } catch {
        msg.error("목록을 불러오지 못했습니다.");
      }
    } finally {
      setLoading(false);
    }
  }, [msg, showDeleted]);

  useEffect(() => {
    fetchList();
  }, [fetchList]);

  // ─── 제출 ──────────────────────────────────────────────────
  const handleSubmit = async (values: any) => {
    if (!window.confirm("작성하신 내용으로 건의를 등록하시겠습니까?")) return;
    setSubmitting(true);
    try {
      const ip = await fetchPublicIp();
      const safeContent = sanitizeHtml(values.content || "");
      const author = (values.author || "").trim() || "익명";
      await addDoc(collection(db, COLLECTION), {
        type: values.type,
        title: values.title.trim(),
        author,
        content: safeContent,
        client_id: clientId,
        ip,
        created_at: serverTimestamp(),
      });
      trackAction("건의 등록", `[${REQUEST_TYPES[values.type]?.label || values.type}] ${values.title.trim()}`);
      msg.success("건의가 등록되었습니다. 감사합니다!");
      form.resetFields();
      fetchList();

      // 텔레그램 알림 전송 (실패해도 등록 흐름에는 영향 없음)
      void sendFeatureRequestNotice({
        typeLabel: REQUEST_TYPES[values.type]?.label || values.type,
        title: values.title.trim(),
        author,
        contentHtml: safeContent,
      });
    } catch (e) {
      console.error(e);
      msg.error("등록에 실패했습니다. 잠시 후 다시 시도해주세요.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (id: string, title: string) => {
    try {
      await softDelete(doc(db, COLLECTION, id));
      trackAction("건의 삭제", title);
      msg.success("삭제되었습니다.");
      fetchList();
    } catch (e) {
      console.error(e);
      msg.error("삭제에 실패했습니다.");
    }
  };

  // 영구 삭제(관리자 전용, 이미 소프트 삭제된 건의만). 복구할 수 없다.
  const handleHardDelete = async (id: string, title: string) => {
    try {
      await deleteDoc(doc(db, COLLECTION, id));
      trackAction("건의 영구 삭제", title);
      msg.success("영구 삭제되었습니다.");
      fetchList();
    } catch (e) {
      console.error(e);
      msg.error("영구 삭제에 실패했습니다.");
    }
  };

  return (
    <div className="page-container" style={{ padding: "40px 20px", maxWidth: "900px", margin: "0 auto" }}>
      {/* 작성 폼 */}
      <Card variant="borderless" className="shadow-sm" style={{ marginBottom: 24 }}>
        <Space align="center" style={{ marginBottom: 4 }}>
          <MessageSquarePlus size={22} style={{ color: "#27ae60" }} />
          <Title level={3} style={{ margin: 0 }}>건의함</Title>
        </Space>
        <Paragraph type="secondary" style={{ marginBottom: 24 }}>
          필요한 기능, 버그, 개선 아이디어, 문의 사항을 자유롭게 남겨주세요. 개발자가 확인 후 반영합니다.
        </Paragraph>

        <Form form={form} layout="vertical" onFinish={handleSubmit} initialValues={{ type: "feature" }}>
          {/* 유형 / 작성자: PC 2열, 모바일 1열 */}
          <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "180px 1fr", columnGap: 16 }}>
            <Form.Item
              name="type"
              label="유형"
              rules={[{ required: true, message: "유형을 선택해주세요." }]}
            >
              <Select>
                {Object.entries(REQUEST_TYPES).map(([key, { label }]) => (
                  <Option key={key} value={key}>{label}</Option>
                ))}
              </Select>
            </Form.Item>

            <Form.Item
              name="author"
              label="작성자 (선택)"
            >
              <Input placeholder="이름 또는 닉네임 (미입력 시 익명)" maxLength={30} />
            </Form.Item>
          </div>

          <Form.Item
            name="title"
            label="제목"
            rules={[{ required: true, message: "제목을 입력해주세요." }]}
          >
            <Input placeholder="요청 내용을 한 줄로 요약해주세요." maxLength={100} showCount />
          </Form.Item>

          <Form.Item
            name="content"
            label="상세 내용"
            required
            rules={[
              {
                validator: (_, v) =>
                  isHtmlEmpty(v || "")
                    ? Promise.reject(new Error("상세 내용을 입력해주세요."))
                    : Promise.resolve(),
              },
            ]}
          >
            <RichTextEditor placeholder="어떤 기능이 필요한지, 어떤 상황에서 불편한지 구체적으로 적어주시면 반영에 큰 도움이 됩니다." />
          </Form.Item>

          <Form.Item style={{ marginBottom: 0 }}>
            <Button
              type="primary"
              htmlType="submit"
              loading={submitting}
              icon={<Send size={15} />}
              style={{ backgroundColor: "#27ae60", borderColor: "#27ae60", height: 44, fontWeight: "bold" }}
              block
            >
              건의 등록
            </Button>
          </Form.Item>
        </Form>
      </Card>

      {/* 목록 */}
      <Card variant="borderless" className="shadow-sm">
        <Space wrap style={{ justifyContent: "space-between", width: "100%", marginBottom: 16 }}>
          <Space size={16} wrap>
            <Title level={4} style={{ margin: 0 }}>
              접수된 요청 <Text type="secondary" style={{ fontSize: 14 }}>({list.length})</Text>
            </Title>
            {showDeletedToggle}
          </Space>
          <Button
            icon={<RefreshCw size={14} className={loading ? "animate-spin" : ""} />}
            onClick={fetchList}
          >
            새로고침
          </Button>
        </Space>

        {loading ? (
          <div style={{ textAlign: "center", padding: "40px 0" }}>
            <Spin />
          </div>
        ) : list.length === 0 ? (
          <Empty description="아직 등록된 요청이 없습니다." style={{ padding: "32px 0" }} />
        ) : (
          <div style={{ display: "flex", flexDirection: "column" }}>
            {list.map((item) => {
              const typeInfo = REQUEST_TYPES[item.type] || REQUEST_TYPES.etc;
              return (
                <div
                  key={item.id}
                  style={{
                    display: "flex",
                    flexDirection: isMobile ? "column" : "row",
                    justifyContent: "space-between",
                    alignItems: isMobile ? "stretch" : "flex-start",
                    gap: 12,
                    padding: "16px 4px",
                    borderBottom: "1px solid #f0f0f0",
                  }}
                >
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <Space size={8} wrap style={{ marginBottom: 8 }}>
                      <Tag color={typeInfo.color} style={{ margin: 0 }}>{typeInfo.label}</Tag>
                      <span style={{ fontWeight: 600 }}>{item.title}</span>
                      {isDeleted(item) && <Tag color="red" style={{ margin: 0 }}>삭제됨</Tag>}
                    </Space>
                    <div
                      className="fr-content"
                      style={{ marginBottom: 8, color: "#333", lineHeight: 1.7 }}
                      dangerouslySetInnerHTML={{ __html: sanitizeHtml(item.content || "") }}
                    />
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      작성자: {item.author || "익명"}
                      {"  ·  "}
                      {formatDateTime(item.created_at, "방금 전")}
                    </Text>
                    <div style={{ marginTop: 4, fontSize: 11, color: "#bfbfbf", wordBreak: "break-all" }}>
                      IP: {item.ip || "-"}
                      {"  ·  "}
                      ID: {item.client_id || "-"}
                      {item.client_id && item.client_id === clientId && (
                        <Tag color="green" style={{ marginLeft: 6, fontSize: 10, lineHeight: "16px", padding: "0 5px" }}>
                          내 글
                        </Tag>
                      )}
                    </div>
                  </div>
                  {(isAdmin || (item.client_id && item.client_id === clientId && !isDeleted(item))) && (
                    <div style={isMobile
                      ? { display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }
                      : { display: "flex", flexDirection: "column", gap: 6, alignItems: "flex-end" }}>
                      {item.client_id && item.client_id === clientId && !isDeleted(item) && (
                        <Popconfirm
                          title="삭제하시겠습니까?"
                          description="삭제 처리되며, 관리자만 삭제된 항목 보기로 확인할 수 있습니다."
                          onConfirm={() => handleDelete(item.id, item.title)}
                          okText="삭제"
                          cancelText="취소"
                          okButtonProps={{ danger: true }}
                        >
                          {isMobile
                            ? <Button danger block size="large" icon={<Trash2 size={14} />}>삭제</Button>
                            : <Button danger type="text" size="small" icon={<Trash2 size={14} />} />}
                        </Popconfirm>
                      )}
                      {isAdmin && (
                        <Popconfirm
                          title="영구 삭제하시겠습니까?"
                          description="복구할 수 없습니다."
                          onConfirm={() => handleHardDelete(item.id, item.title)}
                          okText="영구 삭제"
                          cancelText="취소"
                          okButtonProps={{ danger: true }}
                        >
                          <Button danger type="primary" block={isMobile} size={isMobile ? "large" : "small"} icon={<Trash2 size={14} />}>영구 삭제</Button>
                        </Popconfirm>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </Card>
    </div>
  );
}

export default function FeatureRequestPage() {
  return (
    <ConfigProvider theme={{ token: { colorPrimary: "#27ae60" } }}>
      <App>
        <FeatureRequestContent />
      </App>
    </ConfigProvider>
  );
}
