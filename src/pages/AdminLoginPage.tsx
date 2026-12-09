import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Button, Card, Input, Typography } from "antd";
import { setAccessAuthed } from "../lib/accessAuth";
import { getAdminPassword } from "../lib/firebase";
import { trackAction } from "../lib/tracker";

const { Text } = Typography;

/** 관리자 로그인. 성공하면 헤더에 '방문자 모니터링' 메뉴가 나타난다. */
export default function AdminLoginPage() {
  const navigate = useNavigate();
  const [value, setValue]     = useState("");
  const [error, setError]     = useState("");
  const [loading, setLoading] = useState(false);

  const submit = async () => {
    setLoading(true);
    setError("");
    try {
      // 비밀번호 원본은 Firestore admin_password 문서 (빌드 환경변수 아님)
      const password = await getAdminPassword();
      if (!password) {
        trackAction("관리자 로그인 실패", "비밀번호 미설정");
        setError("관리자 비밀번호가 설정되지 않았거나 조회에 실패했습니다.");
        return;
      }
      if (value !== password) {
        trackAction("관리자 로그인 실패", "비밀번호 불일치"); // 입력한 비밀번호는 기록하지 않는다
        setError("비밀번호가 올바르지 않습니다.");
        return;
      }
      setAccessAuthed(true);
      navigate("/access-logs", { replace: true });
    } finally {
      setLoading(false);
    }
  };

  return (
    <div style={{ width: "100%", maxWidth: 360, margin: "10vh auto", padding: 16, boxSizing: "border-box" }}>
      <Card title="관리자 로그인">
        <Input.Password
          placeholder="비밀번호"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onPressEnter={submit}
        />
        {error && <Text type="danger">{error}</Text>}
        <Button type="primary" block loading={loading} style={{ marginTop: 12 }} onClick={submit}>
          로그인
        </Button>
      </Card>
    </div>
  );
}
