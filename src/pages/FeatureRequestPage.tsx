import { useEffect, useState, useCallback, useMemo } from "react";
import { trackAction } from "../lib/tracker";
import { isDeleted, softDelete, restoreDeleted } from "../lib/softDelete";
import { formatDateTime } from "../lib/formatDate";
import { useShowDeleted } from "../components/ShowDeletedToggle";
import { useIsMobile } from "../lib/useIsMobile";
import { db } from "../lib/firebase";
import { createSalt, hashPassword, verifyPassword } from "../lib/passwordHash";
import { loadIpGeos, formatIpGeo, type IpGeo } from "../lib/ipGeo";
import {
  collection, addDoc, getDocs, query, orderBy, serverTimestamp, deleteDoc, doc, updateDoc,
} from "firebase/firestore";
import {
  Card, Typography, Form, Input, Select, Button, Space, Spin, Tag,
  App, ConfigProvider, Empty, Popconfirm, Modal,
} from "antd";
import { Send, RefreshCw, MessageSquarePlus, Trash2, Undo2, Pencil, KeyRound, Lock, ShieldCheck, User } from "lucide-react";
import RichTextEditor, { sanitizeHtml, isHtmlEmpty } from "../components/RichTextEditor";
import { sendFeatureRequestNotice, sendReplyNotice } from "../lib/telegram";

const { Title, Text, Paragraph } = Typography;
const { Option } = Select;

const COLLECTION         = "feature_requests";
const REPLY_SUBCOLLECTION = "replies";
const UNLOCKED_KEY       = "fr_unlocked_ids";

// 읽기 쉬운 진한 글씨색 (예전 #bfbfbf 는 너무 흐렸음)
const META_COLOR = "#434343";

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
  /** 비밀번호 해시 원본. 평문은 저장하지 않는다. (lib/passwordHash) */
  password_salt?: string;
  password_hash?: string;
  created_at?: any;
  deleted_at?: any;
}

// 답글: feature_requests/{id}/replies/{replyId}. 작성자 구분(role)만 두고 요청 값은 복사하지 않는다.
interface Reply {
  id: string;
  role: "admin" | "user";
  content: string;
  ip?: string;
  created_at?: any;
  /** 관리자가 수정한 시각. 없으면 수정한 적 없음 */
  updated_at?: any;
}

/** 잠긴 글용 부분 마스킹: 앞 keep 글자만 보여주고 나머지는 ●. 실제 글자 수가 드러나지 않게 ● 는 최대 6개. */
function maskText(text: string, keep: number): string {
  const chars = [...(text || "").trim()];
  if (chars.length === 0) return "●●●";
  const rest = Math.min(Math.max(chars.length - keep, 1), 6);
  return chars.slice(0, keep).join("") + "●".repeat(rest);
}

/** 본문 HTML 에서 글자만 뽑는다. (잠긴 글 미리보기용, 태그는 화면에 쓰지 않음) */
function htmlToText(html: string): string {
  return (new DOMParser().parseFromString(html || "", "text/html").body.textContent || "").replace(/\s+/g, " ").trim();
}

// 비밀번호를 맞춘 글 ID. 새로고침해도 탭이 열려 있는 동안은 유지한다. (비밀번호 자체는 저장하지 않음)
function loadUnlocked(): Set<string> {
  try {
    return new Set(JSON.parse(sessionStorage.getItem(UNLOCKED_KEY) || "[]") as string[]);
  } catch {
    return new Set();
  }
}
function saveUnlocked(ids: Set<string>) {
  try {
    sessionStorage.setItem(UNLOCKED_KEY, JSON.stringify([...ids]));
  } catch {
    /* 무시 */
  }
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

// ─── 답글 영역 (잠금 해제된 글에서만 렌더링 → 그때만 답글을 읽는다) ──
function ReplyThread({ requestId, requestTitle, isAdmin, canWrite, geos, onIps }: {
  requestId: string;
  /** 텔레그램 알림에 표시할 건의 제목 (원본은 feature_requests 문서, 여기서는 표시용으로만 받는다) */
  requestTitle: string;
  isAdmin: boolean;
  /** 답글 작성 가능 여부. 비밀번호가 없는 예전 공개 글은 관리자만 답글을 쓴다. */
  canWrite: boolean;
  geos: Record<string, IpGeo>;
  /** 답글 작성자 IP 목록을 부모에 알려 위치 조회(관리자 전용)에 포함시킨다. */
  onIps: (requestId: string, ips: string[]) => void;
}) {
  const { message: msg } = App.useApp();
  const [replies, setReplies] = useState<Reply[]>([]);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState("");
  const [saving, setSaving] = useState(false);
  const isMobile = useIsMobile();

  const load = useCallback(async () => {
    try {
      const snap = await getDocs(
        query(collection(db, COLLECTION, requestId, REPLY_SUBCOLLECTION), orderBy("created_at", "asc"))
      );
      const rows = snap.docs.map((d) => ({ id: d.id, ...(d.data() as object) })) as Reply[];
      setReplies(rows);
      onIps(requestId, rows.filter((r) => r.role === "user" && r.ip).map((r) => r.ip as string));
    } catch {
      msg.error("답글을 불러오지 못했습니다.");
    }
  }, [requestId, msg, onIps]);

  useEffect(() => {
    load();
  }, [load]);

  const send = async () => {
    const content = text.trim();
    if (!content) return;
    setSending(true);
    try {
      const ip = await fetchPublicIp();
      await addDoc(collection(db, COLLECTION, requestId, REPLY_SUBCOLLECTION), {
        role:       isAdmin ? "admin" : "user",
        content,
        ip,
        created_at: serverTimestamp(),
      });
      trackAction(isAdmin ? "건의 관리자 답글" : "건의 답글", requestId);
      // 사용자 답글만 텔레그램으로 알림 (관리자 답글 제외, 실패해도 등록 흐름에는 영향 없음)
      if (!isAdmin) void sendReplyNotice({ requestTitle, content });
      setText("");
      load();
    } catch (e) {
      console.error(e);
      msg.error("답글 등록에 실패했습니다.");
    } finally {
      setSending(false);
    }
  };

  // 관리자 답글 수정(관리자 전용). 내용과 updated_at 만 바꾼다.
  const saveEdit = async () => {
    const content = editText.trim();
    if (!editingId || !content) return;
    setSaving(true);
    try {
      await updateDoc(doc(db, COLLECTION, requestId, REPLY_SUBCOLLECTION, editingId), {
        content,
        updated_at: serverTimestamp(),
      });
      trackAction("건의 관리자 답글 수정", requestId);
      setEditingId(null);
      load();
    } catch (e) {
      console.error(e);
      msg.error("답글 수정에 실패했습니다.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={{ marginTop: 12, paddingLeft: isMobile ? 8 : 12, borderLeft: "3px solid #d9d9d9" }}>
      {replies.map((r) => {
        const admin = r.role === "admin";
        const color = admin ? "#27ae60" : "#1677ff";
        return (
          <div
            key={r.id}
            style={{
              marginBottom: 10,
              borderRadius: 8,
              overflow: "hidden",
              background: "#fff",
              border:     `1px solid ${admin ? "#b7eb8f" : "#d9d9d9"}`,
              borderLeft: `5px solid ${color}`,
            }}
          >
            {/* 헤더: 아바타 + 이름 + 시각 (색 띠로 관리자/작성자 구분) */}
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                padding: "8px 12px",
                background: admin ? "#f6ffed" : "#f0f5ff",
              }}
            >
              <span
                style={{
                  width: 28, height: 28, borderRadius: "50%", background: color, color: "#fff",
                  display: "inline-flex", alignItems: "center", justifyContent: "center", flexShrink: 0,
                }}
              >
                {admin ? <ShieldCheck size={16} /> : <User size={16} />}
              </span>
              <span style={{ fontWeight: 700, color, fontSize: 14 }}>{admin ? "관리자" : "작성자"}</span>
              <span style={{ marginLeft: "auto", fontSize: 13, color: META_COLOR }}>
                {formatDateTime(r.created_at, "방금 전")}
                {r.updated_at && " (수정됨)"}
              </span>
              {admin && isAdmin && editingId !== r.id && (
                <Button
                  size="small"
                  type="text"
                  icon={<Pencil size={13} />}
                  onClick={() => { setEditingId(r.id); setEditText(r.content); }}
                >
                  수정
                </Button>
              )}
            </div>
            <div style={{ padding: isMobile ? "10px 12px" : "10px 14px" }}>
              {editingId === r.id ? (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  <Input.TextArea
                    value={editText}
                    onChange={(e) => setEditText(e.target.value)}
                    autoSize={{ minRows: 2, maxRows: 8 }}
                    maxLength={1000}
                    size={isMobile ? "large" : "middle"}
                  />
                  <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
                    <Button size={isMobile ? "large" : "middle"} onClick={() => setEditingId(null)}>취소</Button>
                    <Button type="primary" size={isMobile ? "large" : "middle"} loading={saving} disabled={!editText.trim()} onClick={saveEdit}>
                      저장
                    </Button>
                  </div>
                </div>
              ) : (
                <div style={{ whiteSpace: "pre-wrap", wordBreak: "break-word", color: "#222", lineHeight: 1.7 }}>{r.content}</div>
              )}
              {!admin && (
                <div style={{ marginTop: 8, fontSize: 13, color: META_COLOR, display: "flex", flexWrap: "wrap", columnGap: 12 }}>
                  <span>IP: {r.ip || "-"}</span>
                  {isAdmin && <span>장소: {formatIpGeo(r.ip ? geos[r.ip] : undefined) || "-"}</span>}
                </div>
              )}
            </div>
          </div>
        );
      })}
      {canWrite && (
        <>
          {/* 모바일: 입력창 아래에 꽉 찬 버튼을 세로로 배치 / PC: 한 줄 */}
          <div style={{ display: "flex", flexDirection: isMobile ? "column" : "row", gap: 8 }}>
            <Input.TextArea
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={isAdmin ? "관리자 답글을 입력하세요." : "답글을 입력하세요."}
              autoSize={{ minRows: isMobile ? 2 : 1, maxRows: 5 }}
              maxLength={1000}
              size={isMobile ? "large" : "middle"}
            />
            <Button
              type="primary"
              loading={sending}
              onClick={send}
              disabled={!text.trim()}
              size={isMobile ? "large" : "middle"}
              block={isMobile}
            >
              답글
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

// ─── 비밀번호 입력 (잠긴 글) ─────────────────────────────────
function UnlockForm({ onSubmit }: { onSubmit: (password: string) => Promise<boolean> }) {
  const [pw, setPw] = useState("");
  const [busy, setBusy] = useState(false);
  const isMobile = useIsMobile();
  const go = async () => {
    if (!pw) return;
    setBusy(true);
    const ok = await onSubmit(pw);
    setBusy(false);
    if (!ok) setPw("");
  };
  // 모바일: 전체 폭 + 큰 터치 영역(입력 글자 16px 로 iOS 확대 방지) / PC: 최대 320px
  return (
    <Space.Compact style={{ maxWidth: isMobile ? "100%" : 320, width: "100%" }}>
      <Input.Password
        value={pw}
        onChange={(e) => setPw(e.target.value)}
        onPressEnter={go}
        placeholder="비밀번호 입력 시 열람"
        size={isMobile ? "large" : "middle"}
        autoComplete="off"
      />
      <Button type="primary" loading={busy} onClick={go} size={isMobile ? "large" : "middle"}>확인</Button>
    </Space.Compact>
  );
}

function FeatureRequestContent() {
  const { message: msg } = App.useApp();
  const [form] = Form.useForm();
  const [list, setList] = useState<FeatureRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [unlocked, setUnlocked] = useState<Set<string>>(loadUnlocked);
  const [geos, setGeos] = useState<Record<string, IpGeo>>({});
  const [replyIps, setReplyIps] = useState<Record<string, string[]>>({});
  const handleReplyIps = useCallback((id: string, ips: string[]) => {
    setReplyIps((prev) => (prev[id]?.join(",") === ips.join(",") ? prev : { ...prev, [id]: ips }));
  }, []);
  const clientId = getClientId();
  const isMobile = useIsMobile();
  const { showDeleted, toggle: showDeletedToggle, isAdmin } = useShowDeleted();

  // 관리자이거나 비밀번호를 맞춘 글만 내용을 볼 수 있다. 판정은 이 함수 한 곳만 사용한다.
  // 비밀번호 해시가 없는 글은 비밀글 기능 이전에 등록된 글이라 전체 공개로 취급한다.
  // 내가 쓴 글(글의 client_id 가 이 브라우저의 client_id 와 같음)은 비밀번호 없이 볼 수 있다.
  const canView = useCallback(
    (item: FeatureRequest) =>
      isAdmin || !item.password_hash || unlocked.has(item.id) || (!!item.client_id && item.client_id === clientId),
    [isAdmin, unlocked, clientId]
  );

  // 장소는 관리자에게만 보인다. 관리자일 때만 IP 위치를 조회한다. (캐시는 lib/ipGeo 의 ip_geo)
  const viewableIpKey = useMemo(
    () => (isAdmin
      ? [...new Set([...list.filter((r) => r.ip).map((r) => r.ip as string), ...Object.values(replyIps).flat()])].sort().join(",")
      : ""),
    [list, isAdmin, replyIps]
  );
  useEffect(() => {
    if (!viewableIpKey) return;
    let cancelled = false;
    void loadIpGeos(viewableIpKey.split(","), (next) => !cancelled && setGeos(next), () => cancelled);
    return () => {
      cancelled = true;
    };
  }, [viewableIpKey]);

  const handleUnlock = async (item: FeatureRequest, password: string): Promise<boolean> => {
    const ok = await verifyPassword(item.password_salt, item.password_hash, password);
    if (!ok) {
      msg.error("비밀번호가 올바르지 않습니다.");
      return false;
    }
    setUnlocked((prev) => {
      const next = new Set(prev).add(item.id);
      saveUnlocked(next);
      return next;
    });
    return true;
  };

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
      const salt   = createSalt();
      await addDoc(collection(db, COLLECTION), {
        type:          values.type,
        title:         values.title.trim(),
        author,
        content:       safeContent,
        client_id:     clientId,
        ip,
        password_salt: salt,
        password_hash: await hashPassword(salt, values.password),
        created_at:    serverTimestamp(),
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

  // 비밀번호 없이 접수된(공개) 예전 글을 작성자 본인(같은 브라우저 ID) 또는 관리자가 비밀글로 전환한다.
  // 원본은 글 문서의 password_salt/password_hash 한 곳뿐이므로, 값을 채우는 것만으로 비밀글이 된다.
  const [pwTarget, setPwTarget] = useState<FeatureRequest | null>(null);
  const [pwValue, setPwValue]   = useState("");
  const [pwSaving, setPwSaving] = useState(false);

  const handleSetPassword = async () => {
    if (!pwTarget || pwValue.length < 4) return;
    setPwSaving(true);
    try {
      const salt = createSalt();
      await updateDoc(doc(db, COLLECTION, pwTarget.id), {
        password_salt: salt,
        password_hash: await hashPassword(salt, pwValue),
      });
      trackAction("건의 비밀글 전환", pwTarget.title);
      msg.success("비밀글로 전환되었습니다.");
      setPwTarget(null);
      setPwValue("");
      fetchList();
    } catch (e) {
      console.error(e);
      msg.error("비밀번호 설정에 실패했습니다.");
    } finally {
      setPwSaving(false);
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

  // 복구(관리자 전용): deleted_at 만 지운다.
  const handleRestore = async (id: string, title: string) => {
    try {
      await restoreDeleted(doc(db, COLLECTION, id));
      trackAction("건의 복구", title);
      msg.success("복구되었습니다.");
      fetchList();
    } catch (e) {
      console.error(e);
      msg.error("복구에 실패했습니다.");
    }
  };

  // 영구 삭제(관리자 전용, 이미 소프트 삭제된 건의만). 복구할 수 없다.
  const handleHardDelete = async (id: string, title: string) => {
    try {
      // 답글(하위 컬렉션)은 문서를 지워도 남으므로 먼저 지운다.
      const replies = await getDocs(collection(db, COLLECTION, id, REPLY_SUBCOLLECTION));
      await Promise.all(replies.docs.map((d) => deleteDoc(d.ref)));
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
    <div className="page-container" style={{ padding: isMobile ? "16px 12px 24px" : "40px 20px", maxWidth: "900px", margin: "0 auto" }}>
      {/* 작성 폼 */}
      <Card variant="borderless" className="shadow-sm" style={{ marginBottom: 24 }}>
        <Space align="center" style={{ marginBottom: 4 }}>
          <MessageSquarePlus size={22} style={{ color: "#27ae60" }} />
          <Title level={3} style={{ margin: 0 }}>건의함</Title>
        </Space>
        <Paragraph type="secondary" style={{ marginBottom: 24 }}>
          필요한 기능, 버그, 개선 아이디어, 문의 사항을 자유롭게 남겨주세요. 개발자가 확인 후 반영합니다.
          모든 글은 비밀글로 등록되며, 설정한 비밀번호를 아는 사람과 관리자만 볼 수 있습니다.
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

          <Form.Item
            name="password"
            label="비밀번호 (비밀글 열람·답글용)"
            extra="분실하면 찾을 수 없습니다. 이 비밀번호를 아는 사람은 글을 보고 답글을 남길 수 있습니다."
            rules={[
              { required: true, message: "비밀번호를 입력해주세요." },
              { min: 4, message: "비밀번호는 4자 이상 입력해주세요." },
            ]}
          >
            <Input.Password placeholder="4자 이상" maxLength={30} autoComplete="new-password" />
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
              const viewable = canView(item);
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
                      {viewable
                        ? <span style={{ fontWeight: 600 }}>{item.title}</span>
                        : <span style={{ fontWeight: 600, color: META_COLOR }}><Lock size={13} style={{ verticalAlign: -2, marginRight: 4 }} />{maskText(item.title, 3)}</span>}
                      {isDeleted(item) && <Tag color="red" style={{ margin: 0 }}>삭제됨</Tag>}
                    </Space>
                    {viewable ? (
                      <>
                        <div
                          className="fr-content"
                          style={{ marginBottom: 8, color: "#333", lineHeight: 1.7 }}
                          dangerouslySetInnerHTML={{ __html: sanitizeHtml(item.content || "") }}
                        />
                        <div style={{ fontSize: 13, color: META_COLOR }}>
                          작성자: {item.author || "익명"}
                          {"  ·  "}
                          {formatDateTime(item.created_at, "방금 전")}
                        </div>
                        <div style={{ marginTop: 4, fontSize: 13, color: META_COLOR, wordBreak: "break-all", display: "flex", flexWrap: "wrap", columnGap: 12, rowGap: 2 }}>
                          <span>IP: {item.ip || "-"}</span>
                          <span>ID: {item.client_id || "-"}</span>
                          {isAdmin && <span>장소: {formatIpGeo(item.ip ? geos[item.ip] : undefined) || "-"}</span>}
                          {item.client_id && item.client_id === clientId && (
                            <Tag color="green" style={{ marginLeft: 6, fontSize: 10, lineHeight: "16px", padding: "0 5px" }}>
                              내 글
                            </Tag>
                          )}
                        </div>
                        <ReplyThread requestId={item.id} requestTitle={item.title} isAdmin={isAdmin} canWrite={isAdmin || !!item.password_hash} geos={geos} onIps={handleReplyIps} />
                      </>
                    ) : (
                      <>
                        <div style={{ color: META_COLOR, lineHeight: 1.7, marginBottom: 6, wordBreak: "break-all" }}>
                          {maskText(htmlToText(item.content), 8)}
                        </div>
                        <div style={{ fontSize: 13, color: META_COLOR, marginBottom: 4 }}>
                          작성자: {maskText(item.author || "익명", 1)}{"  ·  "}{formatDateTime(item.created_at, "방금 전")}
                        </div>
                        <div style={{ fontSize: 13, color: META_COLOR, marginBottom: 8 }}>
                          IP: ●●●.●●●.●●●.●●●{"  ·  "}ID: ●●●●●●●●
                        </div>
                        <UnlockForm onSubmit={(pw) => handleUnlock(item, pw)} />
                      </>
                    )}
                  </div>
                  {(isAdmin || (item.client_id && item.client_id === clientId && !isDeleted(item))) && (
                    <div style={isMobile
                      ? { display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }
                      : { display: "flex", flexDirection: "column", gap: 6, alignItems: "flex-end" }}>
                      {(isAdmin || (item.client_id && item.client_id === clientId)) && !isDeleted(item) && !item.password_hash && (
                        isMobile
                          ? <Button block size="large" icon={<KeyRound size={14} />} onClick={() => { setPwTarget(item); setPwValue(""); }}>비밀글 전환</Button>
                          : <Button size="small" icon={<KeyRound size={14} />} onClick={() => { setPwTarget(item); setPwValue(""); }}>비밀글 전환</Button>
                      )}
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
                      {isAdmin && isDeleted(item) && (
                        <Popconfirm
                          title="복구하시겠습니까?"
                          onConfirm={() => handleRestore(item.id, item.title)}
                          okText="복구"
                          cancelText="취소"
                        >
                          <Button type="primary" block={isMobile} size={isMobile ? "large" : "small"} icon={<Undo2 size={14} />}
                            style={{ backgroundColor: "#27ae60", borderColor: "#27ae60" }}>복구</Button>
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

      <Modal
        title="비밀글로 전환"
        open={!!pwTarget}
        onCancel={() => setPwTarget(null)}
        onOk={handleSetPassword}
        okText="전환"
        cancelText="취소"
        confirmLoading={pwSaving}
        okButtonProps={{ disabled: pwValue.length < 4 }}
      >
        <p style={{ color: META_COLOR }}>
          비밀번호를 설정하면 이 글은 비밀글이 되어, 비밀번호를 아는 사람과 관리자만 볼 수 있습니다.
          분실하면 찾을 수 없습니다.
        </p>
        <Input.Password
          value={pwValue}
          onChange={(e) => setPwValue(e.target.value)}
          onPressEnter={handleSetPassword}
          placeholder="4자 이상"
          maxLength={30}
          autoComplete="new-password"
        />
      </Modal>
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
