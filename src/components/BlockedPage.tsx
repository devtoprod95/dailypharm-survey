import { doc, serverTimestamp, setDoc } from "firebase/firestore";
import { db } from "../lib/firebase";
import { IP_SETTING_COLLECTION, getClientIp } from "../lib/tracker";

/** 접근이 차단된 IP에게 보여주는 화면. 안내 이미지는 public/assets/block_ip.jpeg 를 교체해서 바꾼다. */
const BLOCK_IMAGE = `${import.meta.env.BASE_URL}assets/block_ip.jpeg`;

/** 개발 모드(vite dev) 전용: 내 IP의 차단을 풀고 새로고침한다. 프로덕션 빌드에는 버튼이 나오지 않는다. */
async function unblockMyIp() {
  const ip = await getClientIp();
  await setDoc(
    doc(db, IP_SETTING_COLLECTION, ip),
    { blocked: false, updated_at: serverTimestamp() },
    { merge: true }
  );
  window.location.reload();
}

export default function BlockedPage() {
  return (
    <div className="min-h-screen flex flex-col items-center justify-center gap-4 bg-white p-6">
      <img
        src={BLOCK_IMAGE}
        alt="접근이 제한된 IP입니다"
        className="max-w-full max-h-[80vh] object-contain"
      />
      {import.meta.env.DEV && (
        <button
          onClick={unblockMyIp}
          className="text-[13px] bg-gray-100 text-gray-700 font-semibold px-4 py-2 rounded-lg hover:bg-gray-200"
        >
          [개발모드] 내 IP 차단 해제
        </button>
      )}
    </div>
  );
}
